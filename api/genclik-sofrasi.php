<?php
// Gençlik Sofrası haftalık menüsü (JSON). Kaynak: ABB Sosyal Hizmetler'in herkese açık sayfası.
// Kaynak en fazla 3 saatte bir okunur; araya giren istekler önbellekten yanıtlanır.
// Parametre almaz: yalnızca aşağıdaki sabit adres okunur.
const KAYNAK = 'https://sosyalhizmetler.ankara.bel.tr/hizmetler/genclik-sofralari';
const TAZE_SN = 10800;   // başarılı okumadan sonra
const TEKRAR_SN = 1800;  // başarısız okumadan sonra

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: public, max-age=600');
header('X-Robots-Tag: noindex');

$dosya = sys_get_temp_dir() . '/ogrenciyemek-genclik-' . md5(__DIR__) . '.json';
$kayit = is_file($dosya) ? json_decode((string) file_get_contents($dosya), true) : null;
if (!is_array($kayit)) $kayit = ['days' => [], 'updated' => null, 'checked' => 0, 'status' => 0];

$bekle = $kayit['status'] === 200 ? TAZE_SN : TEKRAR_SN;
if (time() - (int) $kayit['checked'] >= $bekle) {
    $ch = curl_init(KAYNAK);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15, CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_USERAGENT => 'OgrenciYemek/1.0 (+https://ogrenciyemek.com)',
    ]);
    $html = curl_exec($ch);
    $kayit['status'] = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $kayit['checked'] = time();
    if ($kayit['status'] === 200 && is_string($html)) {
        $gunler = ayikla($html);
        if ($gunler) {
            $hepsi = array_replace($kayit['days'], $gunler);
            ksort($hepsi);
            $kayit['days'] = array_slice($hepsi, -15, null, true);
            $kayit['updated'] = gmdate('c');
        }
    }
    file_put_contents($dosya, json_encode($kayit, JSON_UNESCAPED_UNICODE), LOCK_EX);
}

echo json_encode(['source' => KAYNAK, 'updated' => $kayit['updated'], 'sourceStatus' => $kayit['status'], 'days' => (object) $kayit['days']], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

/** Haftalık listeyi ["2026-12-21" => ["DOMATES ÇORBA", …]] biçimine çevirir. */
function ayikla(string $html): array
{
    $doc = new DOMDocument();
    @$doc->loadHTML('<?xml encoding="utf-8">' . $html);
    $x = new DOMXPath($doc);
    $sinif = fn(string $c) => "contains(concat(' ',normalize-space(@class),' '),' $c ')";
    $aylar = ['ocak' => 1, 'şubat' => 2, 'mart' => 3, 'nisan' => 4, 'mayıs' => 5, 'haziran' => 6, 'temmuz' => 7, 'ağustos' => 8, 'eylül' => 9, 'ekim' => 10, 'kasım' => 11, 'aralık' => 12];
    // "28 Aralık 2026 – 1 Ocak 2027" ya da "21 Aralık – 25 Aralık 2026": son yıl haftanın bittiği yıldır.
    $not = $x->evaluate('string(//*[' . $sinif('hz-gs-hafta-not') . '])');
    if (!preg_match_all('/20\d{2}/', $not, $m)) return [];
    $yil = (int) end($m[0]);
    $satirlar = [];
    foreach ($x->query('//li[.//*[' . $sinif('hz-gs-gun') . ']]') as $li) {
        $tarih = mb_strtolower(trim($x->evaluate('string(.//*[' . $sinif('hz-gs-gun') . ']//small)', $li)), 'UTF-8');
        if (!preg_match('/^(\d{1,2})\s+(\S+)/u', $tarih, $t) || !isset($aylar[$t[2]])) continue;
        $yemek = $x->evaluate('string(.//*[' . $sinif('hz-gs-yemekler') . '])', $li);
        $liste = array_values(array_filter(array_map(fn($s) => trim(preg_replace('/\s+/u', ' ', $s)), preg_split('/[·•|]/u', $yemek)), fn($s) => mb_strlen($s) > 1));
        if ($liste) $satirlar[] = [(int) $t[1], $aylar[$t[2]], $liste];
    }
    $sonAy = $satirlar ? end($satirlar)[1] : 0;
    $gunler = [];
    foreach ($satirlar as [$g, $ay, $liste]) {
        $y = ($ay === 12 && $sonAy === 1) ? $yil - 1 : $yil; // yılbaşına denk gelen hafta
        if (checkdate($ay, $g, $y)) $gunler[sprintf('%04d-%02d-%02d', $y, $ay, $g)] = $liste;
    }
    return $gunler;
}
