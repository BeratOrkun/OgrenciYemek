// =====================================================
// ÖğrenciYemek — Hacettepe ve Ankara Üniversitesi menüleri
//
// Veri: github.com/BeratOrkun/uniyemekscrapper (GitHub Actions saatte bir
// üniversite sitelerini çekip GitHub Pages'e JSON yazar; CORS açık).
//   gazi.json (Google Sheet), hacettepe-1.json (Beytepe),
//   hacettepe-2.json (Sıhhiye), anku.json
// Gün işaretleri: holiday:{text} → resmi tatil, invalid:{reason} → doğrulanamadı
// (bu günlerin menüsü asla gösterilmez).
//
// Önlemler:
//  • Her JSON tarayıcıda yeniden doğrulanır: geçersiz tarih, tarihle uyuşmayan
//    gün, yemek adı olmayan kayıt vb. atılır; hiçbir geçerli gün yoksa veri
//    yok sayılır (yanlış menü göstermektense hiç göstermemek).
//  • Ağ yoksa / dosya bozuksa son geçerli veri cihazdan "Kayıtlı" etiketiyle.
//  • O gün için menü yoksa "yayımlanmadı" + resmi sayfa butonu.
// =====================================================

var UniMenus = window.UniMenus = {
    BASE: 'https://beratorkun.github.io/uniyemekscrapper/data/',
    // Yemek görselleri aynı repoda (Pixabay / Wikimedia'dan bir kez indirilip saklanan temsili görseller).
    // imageCredit: lisansı atıf isteyen görsel → sitede lisans bağlantısı, Instagram görselinde kullanılmaz.
    ASSET_BASE: 'https://beratorkun.github.io/uniyemekscrapper/',
    IMAGE_RE: /^img\/yemek\/[a-z0-9-]{1,80}\.webp$/,
    TIMEOUT_MS: 9000,
    CACHE_PREFIX: 'oy_um_',

    UNIS: {
        gazi: {
            key: 'gazi',
            title: 'Gazi Üniversitesi',
            shortTitle: 'Gazi Üniversitesi',
            icon: '🍽️',
            locations: null,
            file: () => 'gazi.json',
            meals: ['ogle'],
            officialUrl: 'https://mediko.gazi.edu.tr/view/page/20412/yemek-listesi',
            sourceNote: 'Kaynak: Gazi Üniversitesi yemek listesi · Menü zorunlu hallerde değişebilir.'
        },
        hacettepe: {
            key: 'hacettepe',
            title: 'Hacettepe Üniversitesi',
            shortTitle: 'Hacettepe',
            icon: '🍽️',
            locations: [{ id: '1', name: 'Beytepe' }, { id: '2', name: 'Sıhhiye' }],
            locationStoreKey: 'oy_hu_loc',
            file: (loc) => `hacettepe-${loc}.json`,
            meals: ['sabah', 'ogle', 'aksam', 'vegan'],
            itemKcal: true, // yemek yemek kalori yayımlıyor (kahvaltı hariç)
            officialUrl: 'https://beslenme.hacettepe.edu.tr/',
            sourceNote: 'Kaynak: beslenme.hacettepe.edu.tr · Menü zorunlu hallerde değişebilir.'
        },
        anku: {
            key: 'anku',
            title: 'Ankara Üniversitesi',
            shortTitle: 'Ankara Üni.',
            icon: '🍽️',
            locations: null,
            file: () => 'anku.json',
            meals: ['ogle'],
            itemKcal: true, // yemek yemek kalori yayımlıyor
            officialUrl: 'https://sks.ankara.edu.tr/yemek-hizmetleri-2/',
            sourceNote: 'Kaynak: Ankara Üniversitesi SKS aylık menüsü · Kalori değerleri yaklaşıktır.'
        }
    },

    MEAL_LABELS: { sabah: 'Kahvaltı', ogle: 'Öğle', aksam: 'Akşam', vegan: 'Vegan' },
    DAY_LABELS: ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'],
    DAY_SHORT: ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'],
    MONTH_LABELS: ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz',
        'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'],

    _files: {},    // dosya adı → { days, live, savedAt, updated }
    _loading: {},  // dosya adı → Promise
    _state: {},    // üni → { date, meal, mealChosen }
    _current: null,

    // ---------------------------------------------------
    // Tarih yardımcıları
    // ---------------------------------------------------
    _pad(n) { return String(n).padStart(2, '0'); },
    _isoOf(d) { return `${d.getFullYear()}-${this._pad(d.getMonth() + 1)}-${this._pad(d.getDate())}`; },
    _dateOf(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); },
    _validISO(iso) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
        const d = this._dateOf(iso);
        return this._isoOf(d) === iso;
    },
    _addDays(iso, n) { const d = this._dateOf(iso); d.setDate(d.getDate() + n); return this._isoOf(d); },
    _mondayOf(iso) { const d = this._dateOf(iso); const wd = d.getDay() === 0 ? 7 : d.getDay(); d.setDate(d.getDate() - (wd - 1)); return this._isoOf(d); },
    _label(iso, withDay = true) {
        const d = this._dateOf(iso);
        const base = `${d.getDate()} ${this.MONTH_LABELS[d.getMonth()]}`;
        return withDay ? `${base} ${this.DAY_LABELS[d.getDay()]}` : base;
    },
    _esc(v) { return window.Screens ? Screens._esc(v) : String(v ?? ''); },
    _clean(s) { return String(s ?? '').replace(/\s+/g, ' ').trim(); },

    // ---------------------------------------------------
    // Doğrulama: yalnızca güvenilir alanlar, temizlenmiş halde
    // ---------------------------------------------------
    sanitize(json, allowedMeals) {
        if (!json || typeof json !== 'object' || !json.days || typeof json.days !== 'object') return null;
        const days = {};
        for (const [iso, day] of Object.entries(json.days)) {
            if (!this._validISO(iso) || !day || day.date !== iso || !day.meals) continue;
            const meals = {};
            for (const key of allowedMeals) {
                const m = day.meals[key];
                if (!m || !Array.isArray(m.items)) continue;
                const items = m.items
                    .filter(it => it && typeof it.name === 'string' && this._clean(it.name) && it.name.length <= 160)
                    .slice(0, 40)
                    .map(it => ({
                        name: this._clean(it.name),
                        category: typeof it.category === 'string' ? this._clean(it.category) : null,
                        kcal: Number.isFinite(it.kcal) && it.kcal > 0 && it.kcal < 5000 ? Math.round(it.kcal) : null,
                        image: typeof it.image === 'string' && this.IMAGE_RE.test(it.image) ? it.image : null,
                        imageCredit: it.imageCredit === true,
                        // Atıflı görselin yerine Instagram görselinde kullanılacak atıfsız kategori görseli
                        imageAlt: it.imageCredit === true && typeof it.imageAlt === 'string' && this.IMAGE_RE.test(it.imageAlt) ? it.imageAlt : null,
                        allergens: Array.isArray(it.allergens)
                            ? it.allergens.filter(a => a && typeof a.code === 'string').slice(0, 14)
                                .map(a => ({ code: this._clean(a.code), description: this._clean(a.description) }))
                            : []
                    }));
                if (!items.length) continue;
                meals[key] = {
                    time: typeof m.time === 'string' && m.time.length < 40 ? this._clean(m.time) : null,
                    totalKcal: Number.isFinite(m.totalKcal) && m.totalKcal > 0 && m.totalKcal < 10000 ? m.totalKcal : null,
                    items
                };
            }
            if (day.invalid && typeof day.invalid.reason === 'string') {
                days[iso] = { date: iso, meals: {}, invalid: { reason: this._clean(day.invalid.reason).slice(0, 120) } };
            } else if (day.holiday && typeof day.holiday.text === 'string') {
                days[iso] = { date: iso, meals: {}, holiday: { text: this._clean(day.holiday.text).slice(0, 120) } };
            } else if (Object.keys(meals).length) {
                days[iso] = { date: iso, meals };
            }
        }
        if (!Object.keys(days).length) return null;
        return { days, updated: typeof json.updated === 'string' ? json.updated : null };
    },

    // ---------------------------------------------------
    // Yükleme (ağ → doğrulama → cihaz önbelleği)
    // ---------------------------------------------------
    _readCache(file) {
        try {
            const raw = Store.get(this.CACHE_PREFIX + file);
            if (!raw) return null;
            const c = JSON.parse(raw);
            return c && c.data && c.savedAt ? c : null;
        } catch {
            return null;
        }
    },

    _writeCache(file, data) {
        try {
            Store.set(this.CACHE_PREFIX + file, JSON.stringify({ savedAt: Date.now(), data }));
        } catch { /* kota / özel mod */ }
    },

    peek(uni, file) {
        if (this._files[file]) return this._files[file];
        const c = this._readCache(file);
        if (c) {
            const clean = this.sanitize(c.data, this.UNIS[uni].meals);
            if (clean) this._files[file] = { ...clean, live: false, savedAt: c.savedAt };
        }
        return this._files[file] || null;
    },

    load(uni, file) {
        if (this._loading[file]) return this._loading[file];
        const cfg = this.UNIS[uni];
        this._loading[file] = (async () => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), this.TIMEOUT_MS);
            try {
                const res = await fetch(this.BASE + file, { signal: controller.signal, cache: 'no-cache' });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const json = await res.json();
                const clean = this.sanitize(json, cfg.meals);
                if (!clean) throw new Error('Geçerli menü yok');
                this._files[file] = { ...clean, live: true, savedAt: Date.now() };
                this._writeCache(file, json);
            } catch {
                const cached = this.peek(uni, file);
                if (cached) cached.live = false;
            } finally {
                clearTimeout(timer);
                delete this._loading[file];
            }
            return this._files[file] || null;
        })();
        return this._loading[file];
    },

    // ---------------------------------------------------
    // Seçimler
    // ---------------------------------------------------
    _location(uni) {
        const cfg = this.UNIS[uni];
        if (!cfg.locations) return null;
        const saved = Store.get(cfg.locationStoreKey);
        return cfg.locations.some(l => l.id === saved) ? saved : cfg.locations[0].id;
    },

    _fileFor(uni) {
        return this.UNIS[uni].file(this._location(uni));
    },

    // Bugün; bugün menü yoksa ve hafta sonuysa gelecek pazartesi
    _targetDate(data) {
        const today = this._isoOf(new Date());
        if (data && data.days[today]) return today;
        const wd = new Date().getDay();
        if (wd === 6) return this._addDays(today, 2);
        if (wd === 0) return this._addDays(today, 1);
        return today;
    },

    // Günün saatine göre varsayılan öğün
    _defaultMeal(uni, day) {
        const cfg = this.UNIS[uni];
        const avail = cfg.meals.filter(m => day && day.meals[m]);
        if (!avail.length) return cfg.meals.includes('ogle') ? 'ogle' : cfg.meals[0];
        const now = new Date();
        const min = now.getHours() * 60 + now.getMinutes();
        const pref = min < 10 * 60 ? 'sabah' : min < 14 * 60 + 30 ? 'ogle' : 'aksam';
        if (avail.includes(pref)) return pref;
        if (avail.includes('ogle')) return 'ogle';
        return avail[0];
    },

    // "Şu an açık" kartı için bugünün öğle yemekleri
    todayDishes(uni) {
        if (!this.UNIS[uni]) return null;
        const data = this.peek(uni, this._fileFor(uni));
        const day = data && data.days[this._isoOf(new Date())];
        const meal = day && day.meals.ogle;
        return meal ? meal.items.map(i => i.name) : null;
    },

    prefetchSelected() {
        // Eski (doğrudan sheet okuyan) Gazi sürümünün önbelleği artık kullanılmıyor
        try { Store.remove('oy_gazi_menu_v1'); } catch { /* yoksay */ }
        const uniName = Store.get('oy_university');
        const uni = uniName && APP_DATA.universities.find(u => u.name === uniName);
        if (!uni || !this.UNIS[uni.inApp]) return Promise.resolve(null);
        return this.load(uni.inApp, this._fileFor(uni.inApp));
    },

    // ---------------------------------------------------
    // Ekran
    // ---------------------------------------------------
    render(container, uni) {
        const cfg = this.UNIS[uni];
        if (!cfg) return;
        this._current = uni;
        this._state[uni] = { date: null, meal: null, mealChosen: false };
        const esc = (v) => this._esc(v);
        const loc = this._location(uni);

        container.innerHTML = `
            <div class="sub-header">
                <button type="button" class="back-btn" onclick="App.showScreen('home')" aria-label="Geri">←</button>
                <h2 class="sub-header-title">${cfg.icon} ${esc(cfg.shortTitle)}</h2>
            </div>

            <div class="gz-head">
                <div class="gz-head-text">
                    <h3 class="gz-title">${esc(cfg.title)} Yemek Menüsü</h3>
                    <p class="gz-sub">${cfg.meals.length > 1 ? 'Kahvaltı · Öğle · Akşam · Vegan' : 'Öğle yemeği · Hafta içi'}</p>
                </div>
                <span class="kyk-status-pill" id="um-status">
                    <span class="status-dot"></span> <span id="um-status-text">Yükleniyor…</span>
                </span>
            </div>

            ${cfg.locations ? `
                <div class="um-seg um-loc" role="tablist" aria-label="Yerleşke">
                    ${cfg.locations.map(l => `
                        <button type="button" role="tab" class="um-seg-btn${l.id === loc ? ' active' : ''}"
                                aria-selected="${l.id === loc}" onclick="UniMenus.setLocation('${uni}','${l.id}')">
                            📍 ${esc(l.name)}
                        </button>`).join('')}
                </div>` : ''}

            <div id="um-body"></div>

            <a href="${esc(cfg.officialUrl)}" target="_blank" rel="noopener noreferrer"
               class="btn btn-secondary btn-full mb-md place-menu-btn" id="um-official-btn">
                📋 Menü güncel değilse tıklayınız <span aria-hidden="true">↗</span>
            </a>
            <p class="um-source">${esc(cfg.sourceNote)}</p>
            <p class="um-source um-img-credit" id="um-img-credit" hidden>
                Yemek görselleri temsilidir · <a href="${this.ASSET_BASE}gorseller.html" target="_blank" rel="noopener noreferrer">görsel lisansları</a>
            </p>
            <div class="um-vid-corner">
                <button type="button" class="um-vid-btn" id="um-vid-btn" hidden
                        onclick="UniMenus.downloadVideo('${uni}', this)" aria-label="Menü videosu oluştur" title="Video">🎬</button>
            </div>
        `;

        const btn = container.querySelector('#um-official-btn');
        if (btn) {
            btn.addEventListener('click', () => {
                try {
                    if (window.OYAnalytics) {
                        const data = this.peek(uni, this._fileFor(uni));
                        const st = this._state[uni];
                        const has = !!(data && st && st.date && data.days[st.date]);
                        window.OYAnalytics.resmiMenuLinkiTiklandi(uni, has);
                    }
                } catch { /* sayaç uygulamayı bozmamalı */ }
            });
        }

        this._refresh(container, uni);
    },

    _refresh(container, uni) {
        const file = this._fileFor(uni);
        if (this.peek(uni, file)) this._renderBody(container, uni);
        else this._renderBody(container, uni, true);
        this._setStatus(container, uni);

        this.load(uni, file).then(() => {
            if (!container.isConnected || App.currentScreen !== uni || this._fileFor(uni) !== file) return;
            this._renderBody(container, uni);
            this._setStatus(container, uni);
        });
    },

    _setStatus(container, uni) {
        const pill = container.querySelector('#um-status');
        const text = container.querySelector('#um-status-text');
        if (!pill || !text) return;
        const file = this._fileFor(uni);
        const data = this._files[file];
        if (this._loading[file] && !data) {
            pill.className = 'kyk-status-pill';
            text.textContent = 'Yükleniyor…';
        } else if (data && data.live) {
            pill.className = 'kyk-status-pill live';
            text.textContent = 'Güncel';
        } else if (data) {
            const when = new Date(data.savedAt).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
            pill.className = 'kyk-status-pill synced';
            text.textContent = `Kayıtlı · ${when}`;
        } else {
            pill.className = 'kyk-status-pill empty';
            text.textContent = navigator.onLine === false ? 'Çevrimdışı' : 'Alınamadı';
        }
    },

    setLocation(uni, id) {
        const cfg = this.UNIS[uni];
        if (!cfg || !cfg.locations || !cfg.locations.some(l => l.id === id)) return;
        Store.set(cfg.locationStoreKey, id);
        const container = document.getElementById('sub-screen');
        if (!container) return;
        container.querySelectorAll('.um-loc .um-seg-btn').forEach((b, i) => {
            const on = cfg.locations[i].id === id;
            b.classList.toggle('active', on);
            b.setAttribute('aria-selected', on);
        });
        this._refresh(container, uni);
    },

    selectDate(uni, iso) {
        const st = this._state[uni];
        if (!st || !this._validISO(iso)) return;
        st.date = iso;
        if (!st.mealChosen) st.meal = null;
        this._renderBody(document.getElementById('sub-screen'), uni);
    },

    selectMeal(uni, meal) {
        const st = this._state[uni];
        if (!st || !this.UNIS[uni].meals.includes(meal)) return;
        st.meal = meal;
        st.mealChosen = true;
        this._renderBody(document.getElementById('sub-screen'), uni);
    },

    stepWeek(uni, dir) {
        const st = this._state[uni];
        const data = this._files[this._fileFor(uni)];
        if (!st || !data) return;
        const monday = this._addDays(this._mondayOf(st.date), dir * 7);
        const week = Array.from({ length: 7 }, (_, i) => this._addDays(monday, i));
        const first = week.find(iso => data.days[iso]);
        if (!first) return;
        this.selectDate(uni, first);
    },

    _kind(category, mealKey) {
        const c = (category || '').toLocaleUpperCase('tr');
        if (mealKey === 'sabah' || c === 'KAHVALTI') return 'diger';
        if (c.includes('ÇORBA')) return 'corba';
        if (c.includes('VEGAN') || c.includes('ETSİZ')) return 'etsiz';
        if (c.includes('ANA')) return 'ana';
        if (/TATLI|MEYVE|İÇECEK|YANINDA|YOĞURT|AYRAN|KOMPOSTO/.test(c)) return 'tatli';
        if (c) return 'yardimci';
        return 'diger';
    },

    // Emoji: önce yemeğin adından; ad ipucu vermezse ("Kat") menüdeki türünden
    _dishIcon(it, mealKey) {
        const byName = window.Screens ? Screens._categorizeDishIcon(it.name) : '🍽️';
        if (byName !== '🍽️') return byName;
        const c = (it.category || '').toLocaleUpperCase('tr');
        if (c.includes('ÇORBA')) return '🥣';
        if (c.includes('MEYVE')) return '🍎';
        if (c.includes('SALATA')) return '🥗';
        if (c.includes('BÖREK')) return '🥧';
        if (c.includes('MAKARNA') || c.includes('PİLAV')) return '🍚';
        if (c.includes('HOŞAF') || c.includes('KOMPOSTO') || c.includes('İÇECEK')) return '🥤';
        if (c.includes('YOĞURT') || c.includes('AYRAN')) return '🥛';
        if (c.includes('TATLI')) return '🍮';
        if (c.includes('VEGAN') || c.includes('ETSİZ')) return '🥦';
        if (c.includes('ANA')) return '🍛';
        if (c.includes('YARDIMCI')) return '🍚';
        if (c.includes('KAHVALTI') || mealKey === 'sabah') return '🍳';
        return '🍽️';
    },

    _niceCategory(category) {
        const c = this._clean(category);
        if (!c) return '';
        if (c.toLocaleUpperCase('tr') === 'ANAYEMEK') return 'Ana Yemek';
        if (c.toLocaleUpperCase('tr') === 'KAHVALTI') return '';
        return c.toLocaleLowerCase('tr').replace(/(^|[\s/])(\p{L})/gu, (m, p, ch) => p + ch.toLocaleUpperCase('tr'));
    },

    _allergenShort(a) {
        const d = (a.description || '').toLocaleLowerCase('tr');
        const map = [
            ['gluten', 'Gluten'], ['süt', 'Süt'], ['yumurta', 'Yumurta'], ['balık', 'Balık'],
            ['yer fıstığı', 'Yer fıstığı'], ['soya', 'Soya'], ['susam', 'Susam'], ['hardal', 'Hardal'],
            ['kereviz', 'Kereviz'], ['sülfit', 'Sülfit'], ['acı bakla', 'Acı bakla'],
            ['yumuşakça', 'Yumuşakça'], ['kabuklu deniz', 'Kabuklular'], ['kabuklu yemiş', 'Kabuklu yemiş'], ['sert kabuklu', 'Kabuklu yemiş']
        ];
        const hit = map.find(([k]) => d.includes(k));
        return hit ? hit[1] : a.code;
    },

    _renderBody(container, uni, loading = false) {
        if (!container) return;
        const body = container.querySelector('#um-body');
        if (!body) return;
        const cfg = this.UNIS[uni];
        const esc = (v) => this._esc(v);
        const file = this._fileFor(uni);
        const data = this._files[file] || this.peek(uni, file);

        if (!data) {
            body.innerHTML = (loading || this._loading[file])
                ? '<div class="kyk-loading-shimmer"><p>Menü yükleniyor...</p></div>'
                : `<div class="kyk-empty-state">
                       <span class="kyk-empty-icon" aria-hidden="true">📡</span>
                       <h3 class="kyk-empty-title">Menüye ulaşılamadı</h3>
                       <p class="kyk-empty-text">İnternet bağlantını kontrol et ya da aşağıdaki butondan resmi menüye bak.</p>
                   </div>`;
            return;
        }

        const st = this._state[uni];
        if (!st.date) st.date = this._targetDate(data);
        const sel = st.date;
        const todayIso = this._isoOf(new Date());
        const day = data.days[sel];
        if (!st.meal || !(day && day.meals[st.meal])) {
            if (!st.mealChosen || !(day && day.meals[st.meal])) st.meal = this._defaultMeal(uni, day);
        }

        // Hafta şeridi: Pzt–Cum her zaman; Cmt/Paz yalnızca menü varsa
        const monday = this._mondayOf(sel);
        const week = Array.from({ length: 7 }, (_, i) => this._addDays(monday, i))
            .filter((iso, i) => i < 5 || data.days[iso] || iso === sel);
        const hasWeek = (m) => Array.from({ length: 7 }, (_, i) => this._addDays(m, i)).some(iso => data.days[iso]);
        const hasPrev = hasWeek(this._addDays(monday, -7));
        const hasNext = hasWeek(this._addDays(monday, 7));

        const chips = week.map(iso => {
            const d = this._dateOf(iso);
            const dd = data.days[iso];
            const cls = ['gz-chip'];
            if (iso === sel) cls.push('active');
            if (iso === todayIso) cls.push('today');
            let mark = '<span class="gz-chip-mark gz-chip-dot" aria-hidden="true"></span>';
            if (!dd) { cls.push('missing'); mark = '<span class="gz-chip-mark">—</span>'; }
            else if (dd.holiday) { cls.push('holiday'); mark = '<span class="gz-chip-mark">Tatil</span>'; }
            else if (dd.invalid) { cls.push('invalid'); mark = '<span class="gz-chip-mark">!</span>'; }
            return `
                <button type="button" class="${cls.join(' ')}" onclick="UniMenus.selectDate('${uni}','${iso}')"
                        aria-pressed="${iso === sel}" aria-label="${esc(this._label(iso))}">
                    <span class="gz-chip-day">${this.DAY_SHORT[d.getDay()]}</span>
                    <span class="gz-chip-date">${d.getDate()}</span>
                    ${mark}
                </button>`;
        }).join('');

        // Öğün sekmeleri (birden fazla öğün olan üniversitede)
        const mealTabs = cfg.meals.length > 1 ? `
            <div class="um-seg um-meals" role="tablist" aria-label="Öğün">
                ${cfg.meals.map(m => {
                    const avail = !!(day && day.meals[m]);
                    return `<button type="button" role="tab" class="um-seg-btn${m === st.meal ? ' active' : ''}${avail ? '' : ' off'}"
                                aria-selected="${m === st.meal}" ${avail ? '' : 'disabled'}
                                onclick="UniMenus.selectMeal('${uni}','${m}')">${this.MEAL_LABELS[m]}</button>`;
                }).join('')}
            </div>` : '';

        // Başlık
        let heading;
        let dateText;
        const target = this._targetDate(data);
        const wd = new Date().getDay();
        if (sel === todayIso) { heading = 'Bugün'; dateText = this._label(sel); }
        else if ((wd === 0 || wd === 6) && sel === target) { heading = 'Pazartesi menüsü'; dateText = this._label(sel, false); }
        else { heading = this.DAY_LABELS[this._dateOf(sel).getDay()]; dateText = this._label(sel, false); }

        const note = ((wd === 0 || wd === 6) && sel === target && sel !== todayIso)
            ? '<p class="gz-note">Hafta sonu menü yayımlanmamış — pazartesi günün menüsü gösteriliyor.</p>' : '';

        let card;
        const meal = day && day.meals[st.meal];
        if (day && day.holiday) {
            const generic = /^\s*resmi\s+tatil\s*$/i.test(day.holiday.text);
            card = `
                <div class="gz-card gz-card-holiday">
                    <span class="gz-empty-icon" aria-hidden="true">🎉</span>
                    <p class="gz-empty-title">Resmi tatil</p>
                    <p class="gz-empty-text">${esc(generic ? 'Bu gün yemekhane hizmet vermiyor.' : day.holiday.text)}</p>
                </div>`;
        } else if (day && day.invalid) {
            card = `
                <div class="gz-card gz-card-empty">
                    <span class="gz-empty-icon" aria-hidden="true">⚠️</span>
                    <p class="gz-empty-title">Bu günün menüsü doğrulanamadı</p>
                    <p class="gz-empty-text">${esc(day.invalid.reason)}. Lütfen aşağıdan resmi menüye bak.</p>
                </div>`;
        } else if (!day) {
            card = `
                <div class="gz-card gz-card-empty">
                    <span class="gz-empty-icon" aria-hidden="true">🗒️</span>
                    <p class="gz-empty-title">Bu gün için menü yayımlanmadı</p>
                    <p class="gz-empty-text">Yayımlandığında burada otomatik görünecek. Resmi menüye aşağıdan bakabilirsin.</p>
                </div>`;
        } else if (!meal) {
            card = `
                <div class="gz-card gz-card-empty">
                    <span class="gz-empty-icon" aria-hidden="true">🗒️</span>
                    <p class="gz-empty-title">${esc(this.MEAL_LABELS[st.meal])} menüsü yayımlanmadı</p>
                </div>`;
        } else {
            const meta = [meal.time ? `⏰ ${esc(meal.time)}` : '', cfg.meals.length > 1 ? esc(this.MEAL_LABELS[st.meal]) : '']
                .filter(Boolean).join(' · ');
            // "Yediklerim": Hacettepe/Ankü yemek yemek kalori yayımlar → tek tek seçilir.
            // Gazi yalnızca öğün toplamını yayımlar → öğün olarak eklenir.
            const yd = window.Yedim;
            const ydMode = cfg.itemKcal ? 'items' : 'meal';
            const locName = cfg.locations ? (cfg.locations.find(l => l.id === this._location(uni)) || {}).name : null;
            const ydKey = yd ? yd.register({
                day: sel,
                grp: `${uni}${cfg.locations ? '-' + this._location(uni) : ''}:${st.meal}`,
                src: uni,
                place: locName ? `${cfg.shortTitle} · ${locName}` : cfg.shortTitle,
                meal: this.MEAL_LABELS[st.meal],
                mode: ydMode,
                items: meal.items.map(it => ({ name: it.name, kcal: it.kcal })),
                total: meal.totalKcal
            }) : null;
            card = `
                <div class="gz-card">
                    <div class="gz-card-head">
                        <div>
                            <span class="gz-card-kicker">${esc(heading)}</span>
                            <h4 class="gz-card-date">${esc(dateText)}</h4>
                            ${meta ? `<span class="um-meta">${meta}</span>` : ''}
                        </div>
                        ${meal.totalKcal ? `<span class="kyk-calorie-badge">🔥 ${meal.totalKcal} kcal</span>` : ''}
                    </div>
                    <div class="gz-dishes${ydKey && ydMode === 'items' ? ' yd-pickable' : ''}${meal.items.some(it => it.image) ? ' has-imgs' : ''}">
                        ${meal.items.map((it, idx) => {
                            const kind = this._kind(it.category, st.meal);
                            const label = this._niceCategory(it.category);
                            const allergens = [...new Set(it.allergens.map(a => this._allergenShort(a)))];
                            const pick = ydKey && ydMode === 'items';
                            const attrs = pick ? yd.itemAttrs(ydKey, idx) : ''; // gelecek günde boş
                            const on = attrs.includes('aria-checked="true"');
                            return `
                            <div class="gz-dish${attrs ? ' yd-pick' : ''}${on ? ' yd-on' : ''}" data-kind="${kind}"${attrs}>
                                <span class="gz-dish-icon${it.image ? ' has-img' : ''}" aria-hidden="true">${this._dishIcon(it, st.meal)}${it.image
                                    ? `<img class="gz-dish-img" src="${this.ASSET_BASE}${it.image}" alt="" width="64" height="64"${it.imageCredit ? ' data-credit="1"' : ''} loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.parentNode.classList.remove('has-img');this.remove()">`
                                    : ''}</span>
                                <span class="gz-dish-text">
                                    <span class="gz-dish-name">${esc(it.name)}</span>
                                    ${label ? `<span class="gz-dish-label">${esc(label)}</span>` : ''}
                                    ${allergens.length ? `<span class="um-allergens">Alerjen: ${esc(allergens.join(', '))}</span>` : ''}
                                </span>
                                ${pick ? yd.itemSide(ydKey, idx) : (it.kcal ? `<span class="um-kcal">${it.kcal} kcal</span>` : '')}
                            </div>`;
                        }).join('')}
                    </div>
                    ${ydKey ? yd.bar(ydKey) : ''}
                </div>
                <button type="button" class="btn btn-secondary btn-full um-shot-btn" onclick="UniMenus.downloadImage('${uni}', this)">
                    📥 Menüyü indir
                </button>`;
        }

        body.innerHTML = `
            ${mealTabs}
            <div class="gz-week">
                <button type="button" class="gz-week-arrow" onclick="UniMenus.stepWeek('${uni}',-1)"
                        ${hasPrev ? '' : 'disabled'} aria-label="Önceki hafta">‹</button>
                <div class="gz-week-chips" style="grid-template-columns: repeat(${week.length}, minmax(0, 1fr));">${chips}</div>
                <button type="button" class="gz-week-arrow" onclick="UniMenus.stepWeek('${uni}',1)"
                        ${hasNext ? '' : 'disabled'} aria-label="Sonraki hafta">›</button>
            </div>
            <p class="gz-week-range">${esc(this._label(week[0], false))} – ${esc(this._label(week[week.length - 1], false))}</p>
            ${note}
            ${card}
        `;
        // Atıf isteyen görsel gösterildiyse lisans bağlantısı görünsün
        const credit = document.getElementById('um-img-credit');
        if (credit) credit.hidden = !body.querySelector('.gz-dish-img[data-credit]');
        const vid = document.getElementById('um-vid-btn');
        if (vid && !this._shotBusy) vid.hidden = !body.querySelector('.um-shot-btn');
    },

    // ---------------------------------------------------
    // Menüyü indir: ekrandaki öğün kartı 1080×1440 (Instagram 3:4) görsel
    // olarak çizilir. Ekran görüntüsü yerine canvas'a yeniden çizilir; böylece
    // her telefonda aynı boyut/kalite çıkar ve kırpma gerekmez.
    // ---------------------------------------------------
    SHOT_W: 1080,
    SHOT_H: 1440,
    SHOT_KIND: {
        corba:    ['#fb923c', 'rgba(251,146,60,0.22)'],
        ana:      ['#f87171', 'rgba(248,113,113,0.22)'],
        yardimci: ['#facc15', 'rgba(250,204,21,0.20)'],
        tatli:    ['#f472b6', 'rgba(244,114,182,0.22)']
    },

    _shotInfo(uni) {
        const cfg = this.UNIS[uni];
        const st = this._state[uni];
        const data = cfg && st && (this._files[this._fileFor(uni)] || this.peek(uni, this._fileFor(uni)));
        const day = data && st.date && data.days[st.date];
        const meal = day && !day.holiday && !day.invalid && day.meals[st.meal];
        if (!meal || !meal.items.length) return null;
        const loc = cfg.locations ? (cfg.locations.find(l => l.id === this._location(uni)) || {}).name : null;
        const mealName = { sabah: 'Kahvaltı', vegan: 'Vegan Menü' }[st.meal] || `${this.MEAL_LABELS[st.meal]} Yemeği`;
        return {
            uni, date: st.date, mealKey: st.meal,
            place: cfg.title + (loc ? ` · ${loc}` : ''),
            dateText: this._label(st.date),
            meta: [mealName, meal.time].filter(Boolean).join(' · '),
            total: meal.totalKcal || null,
            items: meal.items.map(it => ({
                name: it.name,
                label: this._niceCategory(it.category),
                kind: this._kind(it.category, st.meal),
                kcal: it.kcal,
                // Atıf isteyen görsel gönderide kullanılmaz: yerine atıfsız kategori görseli (yoksa emoji)
                image: it.imageCredit ? (it.imageAlt ? this.ASSET_BASE + it.imageAlt : null)
                    : (it.image ? this.ASSET_BASE + it.image : null),
                icon: this._dishIcon(it, st.meal)
            }))
        };
    },

    _shotLoadImg(src) {
        return new Promise(resolve => {
            if (!src) return resolve(null);
            const img = new Image();
            const done = (v) => { clearTimeout(t); resolve(v); };
            const t = setTimeout(() => done(null), 7000);
            img.crossOrigin = 'anonymous';
            img.onload = () => done(img.naturalWidth ? img : null);
            img.onerror = () => done(null);
            img.src = src;
        });
    },

    _shotRound(ctx, x, y, w, h, r) {
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
        else {
            ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
            ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
        }
    },

    // Metni en fazla maxLines satıra sığdırır; sığmazsa yazıyı küçültür
    _shotFit(ctx, text, maxW, weight, size, minSize, maxLines) {
        const FONT = "Inter, -apple-system, 'Segoe UI', Roboto, sans-serif";
        for (let fs = size; fs >= minSize; fs -= 2) {
            ctx.font = `${weight} ${fs}px ${FONT}`;
            const words = text.split(' ');
            const lines = [];
            let cur = '';
            let ok = true;
            for (const w of words) {
                const next = cur ? cur + ' ' + w : w;
                if (ctx.measureText(next).width <= maxW) cur = next;
                else {
                    if (!cur || ctx.measureText(w).width > maxW) { ok = false; break; }
                    lines.push(cur); cur = w;
                }
            }
            if (cur) lines.push(cur);
            if (ok && lines.length <= maxLines) return { lines, size: fs };
        }
        // Son çare: en küçük boyutta, taşan kısım "…" ile kesilir
        ctx.font = `${weight} ${minSize}px ${FONT}`;
        let t = text;
        while (t.length > 1 && ctx.measureText(t + '…').width > maxW * maxLines) t = t.slice(0, -1);
        return this._shotFit(ctx, t + '…', maxW, weight, minSize, minSize - 1, maxLines + 1);
    },

    // Yazı tipleri ve yemek görselleri (görsel ve video için ortak)
    async _shotAssets(info) {
        try {
            if (document.fonts && document.fonts.load) {
                await Promise.race([
                    Promise.all(['500', '600', '700', '800'].map(w => document.fonts.load(`${w} 40px Inter`, 'ÖğrenciYemek çşı'))),
                    new Promise(r => setTimeout(r, 2500))
                ]);
            }
        } catch { /* sistem yazı tipiyle devam */ }
        return Promise.all(info.items.map(it => this._shotLoadImg(it.image)));
    },

    async _shotCanvas(info) {
        const imgs = await this._shotAssets(info);
        const c = document.createElement('canvas');
        c.width = this.SHOT_W; c.height = this.SHOT_H;
        this._shotDraw(c.getContext('2d'), info, imgs, null);
        return c;
    },

    // Videonun zaman çizelgesi (sn). Görselde t = null → her şey son halinde.
    _shotTimeline(n) {
        const rowStart = (i) => 0.95 + i * 0.22;
        const rowsEnd = rowStart(n - 1) + 0.65;
        const shine = rowsEnd + 0.9;
        return { rowStart, rowsEnd, shine, duration: Math.max(7.5, shine + n * 0.08 + 0.9 + 3) };
    },

    // Menü kartını çizer. t (saniye) verilirse öğeler animasyonla gelir:
    // başlık yukarıdan, yemek satırları sırayla sağdan kayar, görseller "pop" yapar,
    // en sonda satırların üstünden bir ışık geçer; son ~3 sn sabit kalır.
    _shotDraw(ctx, info, imgs, t) {
        const W = this.SHOT_W, H = this.SHOT_H, P = 72;
        const FONT = "Inter, -apple-system, 'Segoe UI', Roboto, sans-serif";
        const EMOJI = "'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
        const setLS = (v) => { if ('letterSpacing' in ctx) ctx.letterSpacing = v; };
        const anim = t !== null && t !== undefined;
        const clamp = (v) => Math.max(0, Math.min(1, v));
        const prog = (start, dur) => anim ? clamp((t - start) / dur) : 1;
        const out3 = (x) => 1 - Math.pow(1 - x, 3);
        const back = (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
        const TL = this._shotTimeline(info.items.length);
        ctx.save();
        ctx.clearRect(0, 0, W, H);

        // Arka plan (uygulamanın koyu mor teması); videoda ışıklar yavaşça süzülür
        const drift = anim ? t : 0;
        let g = ctx.createLinearGradient(0, 0, 0, H);
        g.addColorStop(0, '#0b0a18'); g.addColorStop(0.55, '#140f28'); g.addColorStop(1, '#1d1236');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        const gx1 = W - 120 + Math.sin(drift * 0.7) * 50, gy1 = 60 + Math.cos(drift * 0.5) * 40;
        g = ctx.createRadialGradient(gx1, gy1, 0, gx1, gy1, 620);
        g.addColorStop(0, 'rgba(249,115,22,0.20)'); g.addColorStop(1, 'rgba(249,115,22,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        const gx2 = 60 + Math.cos(drift * 0.6) * 60, gy2 = H - 80 + Math.sin(drift * 0.8) * 40;
        g = ctx.createRadialGradient(gx2, gy2, 0, gx2, gy2, 700);
        g.addColorStop(0, 'rgba(168,85,247,0.16)'); g.addColorStop(1, 'rgba(168,85,247,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

        // Başlık
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        let e = out3(prog(0.15, 0.55));
        ctx.save();
        ctx.globalAlpha = e; ctx.translate(0, (1 - e) * -28);
        ctx.fillStyle = '#f97316';
        setLS('3px');
        const place = this._shotFit(ctx, info.place.toLocaleUpperCase('tr'), W - 2 * P, 700, 34, 24, 1);
        ctx.font = `700 ${place.size}px ${FONT}`;
        ctx.fillText(place.lines[0], P, P + 34);
        setLS('0px');
        ctx.restore();

        let badgeW = 0;
        if (info.total) {
            const txt = `${info.total} kcal`;
            ctx.font = `700 34px ${FONT}`;
            badgeW = ctx.measureText(txt).width + 46 + 44;
            const bx = W - P - badgeW, by = P + 70, bh = 68;
            const bp = prog(0.75, 0.6);
            ctx.save();
            ctx.globalAlpha = clamp(bp * 2);
            const sc = 0.5 + 0.5 * back(bp);
            ctx.translate(bx + badgeW / 2, by + bh / 2); ctx.scale(sc, sc); ctx.translate(-(bx + badgeW / 2), -(by + bh / 2));
            this._shotRound(ctx, bx, by, badgeW, bh, 34);
            ctx.fillStyle = 'rgba(249,115,22,0.16)'; ctx.fill();
            ctx.strokeStyle = 'rgba(249,115,22,0.6)'; ctx.lineWidth = 2; ctx.stroke();
            ctx.font = `30px ${EMOJI}`; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff';
            ctx.fillText('🔥', bx + 22, by + bh / 2 + 2);
            ctx.font = `700 34px ${FONT}`; ctx.fillStyle = '#fdba74';
            ctx.fillText(txt, bx + 66, by + bh / 2 + 1);
            ctx.textBaseline = 'alphabetic';
            ctx.restore();
        }
        const title = this._shotFit(ctx, info.dateText, W - 2 * P - (badgeW ? badgeW + 24 : 0), 800, 80, 56, 1);
        e = out3(prog(0.3, 0.6));
        ctx.save();
        ctx.globalAlpha = e; ctx.translate(0, (1 - e) * 40);
        ctx.font = `800 ${title.size}px ${FONT}`;
        ctx.fillStyle = '#f5f5fa';
        ctx.fillText(title.lines[0], P, P + 132);
        ctx.restore();
        e = out3(prog(0.5, 0.5));
        ctx.save();
        ctx.globalAlpha = e; ctx.translate((1 - e) * -30, 0);
        ctx.font = `500 34px ${FONT}`;
        ctx.fillStyle = '#a1a1b5';
        ctx.fillText(info.meta, P, P + 190);
        ctx.restore();

        // Yemekler
        const top = P + 238, bottom = H - 150;
        const n = info.items.length;
        const gap = n > 6 ? 14 : 20;
        const rowH = Math.min(196, (bottom - top - gap * (n - 1)) / n);
        const y0 = top + Math.max(0, ((bottom - top) - (rowH * n + gap * (n - 1))) / 2);
        const anyKcal = info.items.some(it => it.kcal);
        info.items.forEach((it, i) => {
            const y = y0 + i * (rowH + gap);
            const [col, bg] = this.SHOT_KIND[it.kind] || ['#a1a1b5', 'rgba(255,255,255,0.07)'];
            const rs = TL.rowStart(i);
            const rp = prog(rs, 0.65);
            if (rp <= 0) return;
            const re = out3(rp);
            ctx.save();
            ctx.globalAlpha = clamp(rp * 1.8);
            ctx.translate((1 - re) * 180, 0);
            this._shotRound(ctx, P, y, W - 2 * P, rowH, 28);
            const rg = ctx.createLinearGradient(P, 0, W - P, 0);
            rg.addColorStop(0, bg); rg.addColorStop(0.7, 'rgba(255,255,255,0.045)');
            ctx.fillStyle = rg; ctx.fill();
            ctx.strokeStyle = 'rgba(255,255,255,0.09)'; ctx.lineWidth = 2; ctx.stroke();
            ctx.save();
            this._shotRound(ctx, P, y, W - 2 * P, rowH, 28); ctx.clip();
            const sh = rowH * out3(prog(rs + 0.15, 0.5)); // renk şeridi aşağı doğru dolar
            ctx.fillStyle = col; ctx.fillRect(P, y, 8, sh);
            ctx.restore();

            const pad = Math.round(rowH * 0.1);
            const s = rowH - 2 * pad;
            const ix = P + 8 + pad + 6, iy = y + pad;
            const ip = prog(rs + 0.2, 0.55);
            ctx.save();
            ctx.globalAlpha *= clamp(ip * 2);
            const isc = 0.55 + 0.45 * back(ip); // görsel "pop" yaparak yerine oturur
            ctx.translate(ix + s / 2, iy + s / 2); ctx.scale(isc, isc); ctx.translate(-(ix + s / 2), -(iy + s / 2));
            this._shotRound(ctx, ix, iy, s, s, Math.round(s * 0.2));
            ctx.clip();
            if (imgs[i]) {
                const im = imgs[i];
                const k = Math.max(s / im.naturalWidth, s / im.naturalHeight);
                const dw = im.naturalWidth * k, dh = im.naturalHeight * k;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(im, ix + (s - dw) / 2, iy + (s - dh) / 2, dw, dh);
            } else {
                ctx.fillStyle = bg; ctx.fillRect(ix, iy, s, s);
                ctx.font = `${Math.round(s * 0.5)}px ${EMOJI}`;
                ctx.fillStyle = '#fff'; // renkli emoji dolgu saydamlığını alır
                ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText(it.icon, ix + s / 2, iy + s / 2 + s * 0.04);
                ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
            }
            ctx.restore();

            const tx = ix + s + 32;
            let kcalW = 0;
            if (it.kcal) {
                ctx.save();
                ctx.globalAlpha *= out3(prog(rs + 0.4, 0.45));
                ctx.font = `600 ${Math.round(Math.min(34, rowH * 0.19))}px ${FONT}`;
                kcalW = ctx.measureText(`${it.kcal} kcal`).width;
                ctx.fillStyle = '#c4c4d4'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
                ctx.fillText(`${it.kcal} kcal`, W - P - 32, y + rowH / 2);
                ctx.restore();
            }
            const tp = out3(prog(rs + 0.25, 0.5));
            ctx.save();
            ctx.globalAlpha *= tp; ctx.translate((1 - tp) * 28, 0);
            const maxW = W - P - 32 - (anyKcal ? Math.max(kcalW, 120) + 24 : 0) - tx;
            const nameSize = Math.round(Math.min(46, Math.max(30, rowH * 0.235)));
            const nm = this._shotFit(ctx, it.name, maxW, 700, nameSize, Math.max(24, nameSize - 12), 2);
            const lblSize = Math.round(Math.min(30, nm.size * 0.68));
            const lh = nm.size * 1.18;
            const blockH = nm.lines.length * lh + (it.label ? lblSize * 1.45 : 0);
            let ty = y + (rowH - blockH) / 2 + nm.size * 0.92;
            ctx.font = `700 ${nm.size}px ${FONT}`;
            ctx.fillStyle = '#f5f5fa';
            nm.lines.forEach(line => { ctx.fillText(line, tx, ty); ty += lh; });
            if (it.label) {
                ctx.font = `600 ${lblSize}px ${FONT}`;
                ctx.fillStyle = col;
                ctx.fillText(it.label, tx, ty - lh + nm.size * 0.35 + lblSize * 1.2);
            }
            ctx.restore();

            // Işık geçişi: tüm satırlar geldikten sonra soldan sağa parlama
            const shp = anim ? (t - TL.shine - i * 0.08) / 0.9 : -1;
            if (shp > 0 && shp < 1) {
                ctx.save();
                this._shotRound(ctx, P, y, W - 2 * P, rowH, 28); ctx.clip();
                const cx = P - 260 + (W - 2 * P + 520) * out3(shp);
                const lg = ctx.createLinearGradient(cx - 200, 0, cx + 200, 0);
                lg.addColorStop(0, 'rgba(255,255,255,0)'); lg.addColorStop(0.5, 'rgba(255,255,255,0.16)'); lg.addColorStop(1, 'rgba(255,255,255,0)');
                ctx.fillStyle = lg; ctx.fillRect(P, y, W - 2 * P, rowH);
                ctx.restore();
            }
            ctx.restore();
        });

        // Alt bilgi: çizgi soldan uzar, yazılar belirir
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fillRect(P, H - 118, (W - 2 * P) * out3(prog(TL.rowsEnd + 0.1, 0.6)), 2);
        ctx.globalAlpha = out3(prog(TL.rowsEnd + 0.3, 0.5));
        ctx.font = `800 40px ${FONT}`;
        ctx.fillStyle = '#f97316';
        ctx.fillText('ogrenciyemek.com', P, H - 54);
        ctx.font = `500 22px ${FONT}`;
        ctx.fillStyle = '#7c7c92';
        ctx.textAlign = 'right';
        if (imgs.some(Boolean)) {
            ctx.fillText('Görseller temsilidir', W - P, H - 74);
            ctx.fillText('Menü zorunlu hallerde değişebilir', W - P, H - 44);
        } else {
            ctx.fillText('Menü zorunlu hallerde değişebilir', W - P, H - 58);
        }
        ctx.restore();
    },

    _isIOS() {
        return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    },

    async downloadImage(uni, btn) {
        const info = this._shotInfo(uni);
        if (!info || this._shotBusy) return;
        this._shotBusy = true;
        const oldHtml = btn ? btn.innerHTML : '';
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Hazırlanıyor…'; }
        try {
            const canvas = await this._shotCanvas(info);
            const blob = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('blob')), 'image/jpeg', 0.92));
            try { if (window.OYAnalytics && OYAnalytics.menuGorseli) OYAnalytics.menuGorseli(uni); } catch { /* sayaç */ }
            await this._shotDeliver(blob, `ogrenciyemek-${uni}-${info.date}-${info.mealKey}.jpg`, 'Menü görseli indirildi (1080×1440)');
        } catch (e) {
            if (window.Yedim && Yedim.toast) Yedim.toast('Görsel oluşturulamadı, tekrar dene.');
        } finally {
            this._shotBusy = false;
            if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = oldHtml; }
        }
    },

    // Dosyayı kullanıcıya verir: iPhone'da paylaşım menüsü, diğerlerinde indirme
    async _shotDeliver(blob, name, toastMsg) {
        const file = new File([blob], name, { type: blob.type });
        // iPhone: indirilen dosya Fotoğraflar'a değil Dosyalar'a gider →
        // paylaşım menüsü ("Kaydet" / Instagram) kullanılır.
        if (this._isIOS() && navigator.canShare && navigator.canShare({ files: [file] })) {
            try { await navigator.share({ files: [file] }); return; }
            catch (e) {
                if (e && e.name === 'AbortError') return;
                // Dokunma izni beklerken düştüyse önizleme + yeni dokunuşla paylaş
                this._shotPreview(blob, file);
                return;
            }
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name; a.rel = 'noopener';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        if (window.Yedim && Yedim.toast) Yedim.toast(toastMsg);
    },

    // ---------------------------------------------------
    // Menü videosu (Instagram gönderisi/Reels için, 1080×1440, MP4/H.264, 30 fps):
    // görseldeki tasarım animasyonla gelir. Ekranın en altındaki küçük 🎬 butonu.
    // Öncelik: WebCodecs + Mediabunny (gerçek zamandan hızlı, kare atlamaz);
    // yoksa MediaRecorder ile gerçek zamanlı kayıt (yalnızca MP4 destekleyen tarayıcıda).
    // ---------------------------------------------------
    VIDEO_FPS: 30,

    async downloadVideo(uni, btn) {
        const info = this._shotInfo(uni);
        if (!info || this._shotBusy) return;
        this._shotBusy = true;
        const oldHtml = btn ? btn.innerHTML : '';
        const setP = (v) => { if (btn && btn.isConnected) btn.textContent = `${Math.round(v * 100)}%`; };
        if (btn) { btn.disabled = true; btn.classList.add('busy'); setP(0); }
        try {
            const imgs = await this._shotAssets(info);
            const W = this.SHOT_W, H = this.SHOT_H;
            const c = document.createElement('canvas');
            c.width = W; c.height = H;
            const ctx = c.getContext('2d');
            const D = this._shotTimeline(info.items.length).duration;
            const draw = (t) => this._shotDraw(ctx, info, imgs, t);
            const blob = await this._videoWebCodecs(c, draw, D, setP).catch(() => null)
                || await this._videoRecorder(c, draw, D, setP);
            if (!blob) {
                if (window.Yedim && Yedim.toast) Yedim.toast('Bu tarayıcı MP4 video oluşturamıyor (güncel Chrome ya da Safari dene).');
                return;
            }
            try { if (window.OYAnalytics && OYAnalytics.menuVideo) OYAnalytics.menuVideo(uni); } catch { /* sayaç */ }
            await this._shotDeliver(blob, `ogrenciyemek-${uni}-${info.date}-${info.mealKey}.mp4`, 'Menü videosu indirildi (1080×1440)');
        } catch (e) {
            if (window.Yedim && Yedim.toast) Yedim.toast('Video oluşturulamadı, tekrar dene.');
        } finally {
            this._shotBusy = false;
            if (btn && btn.isConnected) { btn.disabled = false; btn.classList.remove('busy'); btn.innerHTML = oldHtml; }
        }
    },

    async _videoWebCodecs(canvas, draw, D, setP) {
        if (typeof VideoEncoder === 'undefined') return null;
        const mb = await import(new URL('js/vendor/mediabunny-mp4.js?v=1', document.baseURI).href);
        const W = canvas.width, H = canvas.height, fps = this.VIDEO_FPS;
        if (!(await mb.canEncodeVideo('avc', { width: W, height: H, bitrate: mb.QUALITY_HIGH }))) return null;
        const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new mb.BufferTarget() });
        const source = new mb.CanvasSource(canvas, { codec: 'avc', bitrate: mb.QUALITY_HIGH, keyFrameInterval: 2 });
        output.addVideoTrack(source, { frameRate: fps });
        await output.start();
        const frames = Math.round(D * fps);
        for (let f = 0; f < frames; f++) {
            draw(f / fps);
            await source.add(f / fps, 1 / fps);
            if (f % 10 === 0) { setP(f / frames); await new Promise(r => setTimeout(r, 0)); }
        }
        await output.finalize();
        setP(1);
        return new Blob([output.target.buffer], { type: 'video/mp4' });
    },

    async _videoRecorder(canvas, draw, D, setP) {
        if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) return null;
        const mime = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1', 'video/mp4']
            .find(m => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m));
        if (!mime) return null; // WebM Instagram'a yüklenemez
        const stream = canvas.captureStream(this.VIDEO_FPS);
        const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8000000 });
        const chunks = [];
        rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
        const stopped = new Promise(r => { rec.onstop = r; });
        draw(0);
        rec.start(250);
        const t0 = performance.now();
        await new Promise(done => {
            const tick = () => {
                const t = (performance.now() - t0) / 1000;
                draw(Math.min(t, D));
                setP(Math.min(1, t / D));
                if (t >= D) return done();
                requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        });
        rec.stop();
        await stopped;
        stream.getTracks().forEach(tr => tr.stop());
        return chunks.length ? new Blob(chunks, { type: 'video/mp4' }) : null;
    },

    _shotPreview(blob, file) {
        const url = URL.createObjectURL(blob);
        const isVideo = /^video\//.test(blob.type);
        const wrap = document.createElement('div');
        wrap.className = 'um-shot-overlay';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-label', isVideo ? 'Menü videosu' : 'Menü görseli');
        wrap.innerHTML = `
            ${isVideo ? `<video src="${url}" autoplay muted loop playsinline controls></video>` : `<img src="${url}" alt="Menü görseli">`}
            <p class="um-shot-tip">${isVideo ? 'Aşağıdan “Kaydet / Paylaş” → “Videoyu Kaydet”.' : 'Görsele basılı tut → “Fotoğraflara Ekle” ya da aşağıdan paylaş.'}</p>
            <div class="um-shot-actions">
                <button type="button" class="btn btn-primary" data-act="share">Kaydet / Paylaş</button>
                <button type="button" class="btn btn-secondary" data-act="close">Kapat</button>
            </div>`;
        const close = () => { wrap.remove(); URL.revokeObjectURL(url); };
        wrap.addEventListener('click', async (ev) => {
            const act = ev.target.closest('[data-act]');
            if (ev.target === wrap || (act && act.dataset.act === 'close')) return close();
            if (act && act.dataset.act === 'share') {
                try { await navigator.share({ files: [file] }); close(); } catch { /* iptal */ }
            }
        });
        document.body.appendChild(wrap);
    }
};

window.UniMenus = UniMenus;
