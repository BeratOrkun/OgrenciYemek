// =====================================================
// ÖğrenciYemek — "Yediklerim" günlüğü
//
// Kullanıcı menülerde yediklerini işaretler; kayıtlar YALNIZCA bu cihazda
// (localStorage, Store katmanı) tutulur, hiçbir sunucuya gitmez.
//
// Kalori kuralı: yalnızca kurumun yayımladığı değer gösterilir.
//   • Hacettepe, Ankü  → yemek yemek kalori (tek tek seçilir)
//   • KYK, Gazi        → yalnızca öğün toplamı (öğün olarak eklenir)
//   • Gençlik Sofrası, Çankaya, Millet → kalori yayımlanmıyor: "bilinmiyor"
//   • Kullanıcının elle eklediği kayıtta kendi yazdığı değer ("senin girdiğin")
// Tahmin/ortalama değer ÜRETİLMEZ.
//
// Menü ekranları bir "menü" kaydeder (register) ve satırlara data-yd-*
// öznitelikleri koyar; tıklamalar burada tek bir dinleyiciyle yakalanır.
// Her değişiklikte 'oy-yedim' olayı yayılır, açık ekranlar kendini eşitler.
// =====================================================

var Yedim = window.Yedim = {
    KEY: 'oy_yedim_v1',
    KEEP_DAYS: 60,
    MAX_PER_DAY: 80,
    PORTIONS: [0.5, 1, 1.5, 2, 2.5, 3],

    _data: null,      // { days: { ISO: [entry] } }
    _menus: {},       // menü anahtarı → menü tanımı (ekranların kaydettiği)
    isOpen: false,
    _viewDay: null,   // açık günlükte gösterilen gün
    _toastTimer: null,

    MONTHS: ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'],
    DAYS: ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'],
    DAYS_SHORT: ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'],

    // ---------------------------------------------------
    // Yardımcılar
    // ---------------------------------------------------
    _esc(v) {
        return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    },
    _clean(s, max = 120) { return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max); },
    _pad(n) { return String(n).padStart(2, '0'); },
    today() { const d = new Date(); return `${d.getFullYear()}-${this._pad(d.getMonth() + 1)}-${this._pad(d.getDate())}`; },
    _dateOf(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); },
    _isoOf(d) { return `${d.getFullYear()}-${this._pad(d.getMonth() + 1)}-${this._pad(d.getDate())}`; },
    _addDays(iso, n) { const d = this._dateOf(iso); d.setDate(d.getDate() + n); return this._isoOf(d); },
    _validISO(iso) { return typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) && this._isoOf(this._dateOf(iso)) === iso; },
    _kcalOk(v) { return Number.isFinite(v) && v > 0 && v < 10000 ? Math.round(v) : null; },
    _num(n) { return Math.round(n).toLocaleString('tr-TR'); },
    _portionText(p) {
        const whole = Math.floor(p);
        const half = p - whole >= 0.5;
        if (!whole) return '½ porsiyon';
        return `${whole}${half ? '½' : ''} porsiyon`;
    },
    _dayLabel(iso) {
        const today = this.today();
        const d = this._dateOf(iso);
        const base = `${d.getDate()} ${this.MONTHS[d.getMonth()]}`;
        if (iso === today) return `Bugün · ${base}`;
        if (iso === this._addDays(today, -1)) return `Dün · ${base}`;
        return `${base} ${this.DAYS[d.getDay()]}`;
    },
    _mealPhrase(meal) {
        const k = String(meal || '').toLocaleLowerCase('tr');
        return ({
            'kahvaltı': 'Bu kahvaltıyı yedim',
            'öğle': 'Bu öğle yemeğini yedim',
            'akşam': 'Bu akşam yemeğini yedim',
            'vegan': 'Bu vegan menüyü yedim'
        })[k] || 'Bu öğünü yedim';
    },
    _uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); },
    _track(eylem, kaynak) {
        try { if (window.OYAnalytics && OYAnalytics.yedim) OYAnalytics.yedim(eylem, kaynak); } catch { /* sayaç asla bozmamalı */ }
    },

    // ---------------------------------------------------
    // Depolama (doğrulanarak okunur, eski günler budanır)
    // ---------------------------------------------------
    _sanitizeEntry(e, iso) {
        if (!e || typeof e !== 'object') return null;
        const kind = ['item', 'meal', 'manual'].includes(e.kind) ? e.kind : null;
        const name = this._clean(e.name);
        if (!kind || !name) return null;
        const portion = this.PORTIONS.includes(e.portion) ? e.portion : 1;
        return {
            id: this._clean(e.id, 24) || this._uid(),
            d: iso,
            t: Number.isFinite(e.t) ? e.t : Date.now(),
            kind,
            grp: this._clean(e.grp, 80),
            src: this._clean(e.src, 40),
            place: this._clean(e.place, 60),
            meal: this._clean(e.meal, 30),
            name,
            kcal: this._kcalOk(e.kcal),
            kcalBy: e.kcalBy === 'user' ? 'user' : 'official',
            items: Array.isArray(e.items) ? e.items.map(i => this._clean(i)).filter(Boolean).slice(0, 24) : undefined,
            portion
        };
    },

    _load() {
        if (this._data) return this._data;
        let days = {};
        try {
            const raw = Store.get(this.KEY);
            const parsed = raw ? JSON.parse(raw) : null;
            if (parsed && parsed.days && typeof parsed.days === 'object') {
                for (const [iso, list] of Object.entries(parsed.days)) {
                    if (!this._validISO(iso) || !Array.isArray(list)) continue;
                    const clean = list.map(e => this._sanitizeEntry(e, iso)).filter(Boolean).slice(0, this.MAX_PER_DAY);
                    if (clean.length) days[iso] = clean;
                }
            }
        } catch { days = {}; }
        this._data = { days };
        this._prune();
        return this._data;
    },

    _prune() {
        const oldest = this._addDays(this.today(), -this.KEEP_DAYS);
        for (const iso of Object.keys(this._data.days)) {
            if (iso < oldest || !this._data.days[iso].length) delete this._data.days[iso];
        }
    },

    _save() {
        this._prune();
        // Kayıtta gereksiz alan tutma
        const days = {};
        for (const [iso, list] of Object.entries(this._data.days)) {
            days[iso] = list.map(({ d, ...rest }) => rest);
        }
        const ok = Store.set(this.KEY, JSON.stringify({ v: 1, days }));
        this._emit();
        return ok;
    },

    _emit() {
        try { window.dispatchEvent(new CustomEvent('oy-yedim')); } catch { /* eski tarayıcı */ }
    },

    list(iso) {
        return (this._load().days[iso] || []).slice().sort((a, b) => a.t - b.t);
    },

    totals(iso) {
        const list = this.list(iso);
        let kcal = 0, known = 0, unknown = 0, userKcal = false;
        for (const e of list) {
            if (e.kcal) { kcal += e.kcal * e.portion; known++; if (e.kcalBy === 'user') userKcal = true; }
            else unknown++;
        }
        return { kcal: Math.round(kcal), known, unknown, count: list.length, userKcal };
    },

    _push(entry) {
        const data = this._load();
        const list = data.days[entry.d] || (data.days[entry.d] = []);
        if (list.length >= this.MAX_PER_DAY) {
            this.toast('Bir güne en fazla 80 kayıt eklenebilir.');
            return false;
        }
        list.push(entry);
        return true;
    },

    _removeWhere(iso, fn) {
        const data = this._load();
        const list = data.days[iso];
        if (!list) return 0;
        const before = list.length;
        data.days[iso] = list.filter(e => !fn(e));
        return before - data.days[iso].length;
    },

    // ---------------------------------------------------
    // Menü kaydı (ekranlar çağırır)
    //
    // meta = {
    //   day: 'YYYY-MM-DD', grp: 'hacettepe-1:ogle', src: 'hacettepe',
    //   place: 'Hacettepe · Beytepe', meal: 'Öğle',
    //   mode: 'items' | 'meal',
    //   items: [{ name, kcal|null }],
    //   total: kcal|null   (mode 'meal' için öğün toplamı)
    //   note: 'Tahmini menü' (isteğe bağlı)
    // }
    // ---------------------------------------------------
    register(meta) {
        if (!meta || !this._validISO(meta.day) || !meta.grp) return null;
        const key = `${meta.day}|${meta.grp}`;
        this._menus[key] = {
            day: meta.day,
            grp: this._clean(meta.grp, 80),
            src: this._clean(meta.src, 40),
            place: this._clean(meta.place, 60),
            meal: this._clean(meta.meal, 30),
            mode: meta.mode === 'items' ? 'items' : 'meal',
            items: (meta.items || []).map(i => ({ name: this._clean(i.name), kcal: this._kcalOk(i.kcal) })).filter(i => i.name),
            total: this._kcalOk(meta.total),
            label: this._clean(meta.label, 60)
        };
        return key;
    },

    _menu(key) { return this._menus[key] || null; },

    canLog(day) { return this._validISO(day) && day <= this.today() && day >= this._addDays(this.today(), -this.KEEP_DAYS); },

    _findItem(m, name) {
        return (this._load().days[m.day] || []).find(e => e.kind === 'item' && e.grp === m.grp && e.name === name) || null;
    },
    _findMeal(m) {
        return (this._load().days[m.day] || []).find(e => e.kind === 'meal' && e.grp === m.grp) || null;
    },

    toggleItem(key, idx) {
        const m = this._menu(key);
        const it = m && m.items[idx];
        if (!it) return;
        if (!this.canLog(m.day)) { this.toast('Gelecek günler için kayıt eklenemez.'); return; }
        const found = this._findItem(m, it.name);
        if (found) {
            this._removeWhere(m.day, e => e.id === found.id);
            this._save();
            this._track('cikar', m.src);
            this.toast(`Çıkarıldı: ${it.name}`, m.day);
        } else {
            const ok = this._push({
                id: this._uid(), d: m.day, t: Date.now(), kind: 'item', grp: m.grp, src: m.src,
                place: m.place, meal: m.meal, name: it.name, kcal: it.kcal, kcalBy: 'official', portion: 1
            });
            if (!ok) return;
            this._save();
            this._track('ekle', m.src);
            this.toast(`Eklendi: ${it.name}`, m.day, true);
        }
    },

    // Öğündeki tüm yemekleri ekle; hepsi zaten ekliyse hepsini çıkar
    toggleAll(key) {
        const m = this._menu(key);
        if (!m || m.mode !== 'items' || !this.canLog(m.day)) return;
        const missing = m.items.filter(it => !this._findItem(m, it.name));
        if (missing.length) {
            let t = Date.now();
            for (const it of missing) {
                if (!this._push({
                    id: this._uid(), d: m.day, t: t++, kind: 'item', grp: m.grp, src: m.src,
                    place: m.place, meal: m.meal, name: it.name, kcal: it.kcal, kcalBy: 'official', portion: 1
                })) break;
            }
            this._save();
            this._track('hepsini-ekle', m.src);
            this.toast(`${missing.length} yemek eklendi`, m.day, true);
        } else {
            const n = this._removeWhere(m.day, e => e.kind === 'item' && e.grp === m.grp);
            this._save();
            this._track('hepsini-cikar', m.src);
            this.toast(`${n} yemek çıkarıldı`, m.day);
        }
    },

    toggleMeal(key) {
        const m = this._menu(key);
        if (!m) return;
        if (!this.canLog(m.day)) { this.toast('Gelecek günler için kayıt eklenemez.'); return; }
        const found = this._findMeal(m);
        if (found) {
            this._removeWhere(m.day, e => e.id === found.id);
            this._save();
            this._track('ogun-cikar', m.src);
            this.toast(`Çıkarıldı: ${m.place} ${m.meal.toLocaleLowerCase('tr')}`, m.day);
        } else {
            const ok = this._push({
                id: this._uid(), d: m.day, t: Date.now(), kind: 'meal', grp: m.grp, src: m.src,
                place: m.place, meal: m.meal, name: m.label || `${m.meal} menüsü`, kcal: m.total, kcalBy: 'official',
                items: m.items.map(i => i.name), portion: 1
            });
            if (!ok) return;
            this._save();
            this._track('ogun-ekle', m.src);
            this.toast(`Eklendi: ${m.place} ${m.meal.toLocaleLowerCase('tr')}`, m.day, true);
        }
    },

    setPortion(id, dir) {
        const iso = this._viewDay || this.today();
        const e = (this._load().days[iso] || []).find(x => x.id === id);
        if (!e) return;
        const i = this.PORTIONS.indexOf(e.portion);
        const next = this.PORTIONS[Math.min(this.PORTIONS.length - 1, Math.max(0, (i < 0 ? 1 : i) + dir))];
        if (next === e.portion) return;
        e.portion = next;
        this._save();
    },

    removeEntry(id) {
        const iso = this._viewDay || this.today();
        const e = (this._load().days[iso] || []).find(x => x.id === id);
        if (!e) return;
        this._removeWhere(iso, x => x.id === id);
        this._lastRemoved = e;
        this._save();
        this._track('sil', e.src || 'elle');
        this.toast(`Silindi: ${e.name}`, iso, false, true);
    },

    undoRemove() {
        const e = this._lastRemoved;
        if (!e) return;
        this._lastRemoved = null;
        if (this._push({ ...e })) this._save();
        this.hideToast();
    },

    clearDay() {
        const iso = this._viewDay || this.today();
        const n = this.list(iso).length;
        if (!n) return;
        let ok = true;
        try { ok = window.confirm(`${this._dayLabel(iso)} için ${n} kaydın tamamı silinsin mi?`); } catch { ok = true; }
        if (!ok) return;
        delete this._load().days[iso];
        this._save();
        this._track('gunu-temizle', 'gunluk');
    },

    addManual(form) {
        const iso = this._viewDay || this.today();
        if (!this.canLog(iso)) return;
        const nameEl = form.querySelector('[name="yd-name"]');
        const kcalEl = form.querySelector('[name="yd-kcal"]');
        const name = this._clean(nameEl && nameEl.value, 80);
        const rawKcal = kcalEl && String(kcalEl.value).trim();
        // "280", "280 kcal", "280,5" kabul edilir
        const numMatch = rawKcal ? rawKcal.match(/\d+(?:[.,]\d+)?/) : null;
        const kcal = numMatch ? Number(numMatch[0].replace(',', '.')) : (rawKcal ? NaN : null);
        if (!name) { if (nameEl) nameEl.focus(); return; }
        if (rawKcal && !this._kcalOk(kcal)) {
            this.toast('Kalori 1 ile 9999 arasında bir sayı olmalı.');
            if (kcalEl) kcalEl.focus();
            return;
        }
        const ok = this._push({
            id: this._uid(), d: iso, t: Date.now(), kind: 'manual', grp: 'elle', src: 'elle',
            place: 'Kendi eklediğin', meal: '', name, kcal: this._kcalOk(kcal), kcalBy: 'user', portion: 1
        });
        if (!ok) return;
        form.reset();
        this._manualOpen = false;
        this._save();
        this._track('elle-ekle', 'elle');
    },

    // ---------------------------------------------------
    // Menü ekranları için HTML parçaları
    // ---------------------------------------------------

    // Seçilebilir yemek satırının öznitelikleri (UniMenus .gz-dish üzerinde)
    itemAttrs(key, idx) {
        const m = this._menu(key);
        if (!m || !this.canLog(m.day)) return '';
        const it = m.items[idx];
        const on = !!(it && this._findItem(m, it.name));
        return ` data-yd-act="item" data-yd-key="${this._esc(key)}" data-yd-i="${idx}" role="checkbox" tabindex="0" aria-checked="${on}"`;
    },

    // Satırın sağ tarafı: kalori + onay kutusu
    itemSide(key, idx) {
        const m = this._menu(key);
        const it = m && m.items[idx];
        if (!it) return '';
        const kcal = it.kcal
            ? `<span class="yd-kcal">${this._num(it.kcal)} kcal</span>`
            : '<span class="yd-kcal yd-kcal-unknown">kalori bilinmiyor</span>';
        const box = this.canLog(m.day) ? '<span class="yd-check" aria-hidden="true"></span>' : '';
        return `<span class="yd-side">${kcal}${box}</span>`;
    },

    // Öğün altındaki çubuk: seçim özeti (items) ya da "öğünü ekle" butonu (meal)
    bar(key) {
        const m = this._menu(key);
        if (!m) return '';
        const esc = (v) => this._esc(v);
        if (!this.canLog(m.day)) {
            return `<div class="yd-bar yd-bar-off" data-yd-bar="${esc(key)}"><span class="yd-bar-hint">🗓️ Gelecek günler için kayıt eklenemez — o gün geldiğinde işaretleyebilirsin.</span></div>`;
        }
        if (m.mode === 'items') {
            const picked = m.items.filter(it => this._findItem(m, it.name));
            const kcal = picked.reduce((s, it) => {
                const e = this._findItem(m, it.name);
                return s + (it.kcal ? it.kcal * (e ? e.portion : 1) : 0);
            }, 0);
            const unknown = picked.filter(it => !it.kcal).length;
            const all = picked.length === m.items.length;
            const summary = picked.length
                ? `<span class="yd-bar-main"><strong>${picked.length}/${m.items.length}</strong> yemek seçildi</span>
                   <span class="yd-bar-sub">${kcal ? `${this._num(kcal)} kcal` : ''}${kcal && unknown ? ' · ' : ''}${unknown ? `${unknown} yemeğin kalorisi bilinmiyor` : ''}</span>`
                : `<span class="yd-bar-main">Yediklerine dokun</span>
                   <span class="yd-bar-sub">Seçtiğin yemekler günlüğüne eklenir</span>`;
            return `
                <div class="yd-bar${picked.length ? ' has' : ''}" data-yd-bar="${esc(key)}">
                    <span class="yd-bar-text">${summary}</span>
                    <button type="button" class="yd-bar-btn${all ? ' ghost' : ''}" data-yd-act="all" data-yd-key="${esc(key)}">
                        ${all ? 'Hepsini çıkar' : picked.length ? 'Kalanları ekle' : 'Hepsini ekle'}
                    </button>
                    ${picked.length ? `<button type="button" class="yd-bar-link" data-yd-act="open" data-yd-day="${esc(m.day)}">Günlük ›</button>` : ''}
                </div>`;
        }
        const added = this._findMeal(m);
        const kcal = m.total ? `${this._num(m.total)} kcal` : 'Kalori bilinmiyor';
        return `
            <div class="yd-bar yd-bar-meal${added ? ' has' : ''}" data-yd-bar="${esc(key)}">
                <button type="button" class="yd-meal-btn" data-yd-act="meal" data-yd-key="${esc(key)}" aria-pressed="${!!added}">
                    <span class="yd-meal-check" aria-hidden="true"></span>
                    <span class="yd-meal-text">
                        <span class="yd-meal-title">${added ? 'Günlüğüne eklendi' : esc(this._mealPhrase(m.meal))}</span>
                        <span class="yd-meal-sub">${added ? 'Kaldırmak için tekrar dokun' : (m.total ? 'Kurumun yayımladığı öğün toplamı' : 'Bu yer kalori bilgisi yayımlamıyor')}</span>
                    </span>
                    <span class="yd-meal-kcal${m.total ? '' : ' unknown'}">${kcal}</span>
                </button>
                ${added ? `<button type="button" class="yd-bar-link" data-yd-act="open" data-yd-day="${esc(m.day)}">Günlük ›</button>` : ''}
            </div>`;
    },

    // Açık ekrandaki satır ve çubukları yeniden çizmeden eşitle
    sync(root = document) {
        root.querySelectorAll('[data-yd-act="item"]').forEach(el => {
            const m = this._menu(el.getAttribute('data-yd-key'));
            const it = m && m.items[Number(el.getAttribute('data-yd-i'))];
            const on = !!(it && this._findItem(m, it.name));
            el.setAttribute('aria-checked', on);
            el.classList.toggle('yd-on', on);
        });
        root.querySelectorAll('[data-yd-bar]').forEach(el => {
            const html = this.bar(el.getAttribute('data-yd-bar'));
            if (!html) return;
            const tmp = document.createElement('div');
            tmp.innerHTML = html.trim();
            if (tmp.firstElementChild) el.replaceWith(tmp.firstElementChild);
        });
    },

    // ---------------------------------------------------
    // Ana ekran kartı
    // ---------------------------------------------------
    renderHome() {
        const el = document.getElementById('yd-home');
        if (!el) return;
        const iso = this.today();
        const tot = this.totals(iso);
        const list = this.list(iso);
        const esc = (v) => this._esc(v);
        if (!tot.count) {
            el.innerHTML = `
                <button type="button" class="yd-home-btn" data-yd-act="open" aria-label="Bugün yediklerim günlüğünü aç">
                    <span class="yd-home-icon" aria-hidden="true">🍽️</span>
                    <span class="yd-home-text">
                        <span class="yd-home-title">Bugün yediklerim</span>
                        <span class="yd-home-sub">Menülerde yediklerine dokun, kalorini burada topla</span>
                    </span>
                    <span class="yd-home-arrow" aria-hidden="true">›</span>
                </button>`;
            return;
        }
        const names = list.map(e => e.kind === 'meal' ? `${e.place} ${e.meal.toLocaleLowerCase('tr')}` : e.name);
        const shown = names.slice(0, 3);
        el.innerHTML = `
            <button type="button" class="yd-home-btn filled" data-yd-act="open" aria-label="Bugün yediklerim: ${tot.kcal} kilokalori, günlüğü aç">
                <span class="yd-home-icon" aria-hidden="true">🍽️</span>
                <span class="yd-home-text">
                    <span class="yd-home-title">Bugün yediklerim</span>
                    <span class="yd-home-total">
                        ${tot.known ? `<strong>${this._num(tot.kcal)}</strong> kcal` : '<strong>Kalori bilinmiyor</strong>'}
                        ${tot.known && tot.unknown ? `<em>+ ${tot.unknown} kaydın kalorisi bilinmiyor</em>` : ''}
                    </span>
                    <span class="yd-home-chips">${shown.map(n => `<span class="yd-chip">${esc(n)}</span>`).join('')}${names.length > shown.length ? `<span class="yd-chip more">+${names.length - shown.length}</span>` : ''}</span>
                </span>
                <span class="yd-home-arrow" aria-hidden="true">›</span>
            </button>`;
    },

    // ---------------------------------------------------
    // Günlük (alt sayfa)
    // ---------------------------------------------------
    _ensureModal() {
        let modal = document.getElementById('yd-modal');
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'yd-modal';
        modal.className = 'modal-overlay yd-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'yd-title');
        modal.innerHTML = '<div class="modal-content yd-sheet" id="yd-sheet"></div>';
        modal.addEventListener('click', (e) => { if (e.target === modal) this.close(); });
        document.body.appendChild(modal);
        return modal;
    },

    open(day) {
        const modal = this._ensureModal();
        this._viewDay = this._validISO(day) && day <= this.today() ? day : this.today();
        this._manualOpen = false;
        this.hideToast();
        this._renderSheet();
        if (!this.isOpen) {
            modal.classList.add('active');
            this.isOpen = true;
            try { if (window.App) App.closeUniPicker(true); } catch { /* yoksay */ }
            // Geri tuşu önce günlüğü kapatsın
            try { if (window.App) App._safeHistoryPush({ oyModal: 'yedim', oyDepth: App._historyDepth }, ''); } catch { /* yoksay */ }
            this._track('gunluk-ac', 'gunluk');
            const sheet = document.getElementById('yd-sheet');
            if (sheet) { sheet.scrollTop = 0; sheet.focus({ preventScroll: true }); }
        }
    },

    // silent: geçmişe dokunmadan (popstate'ten)
    close(silent = false) {
        const modal = document.getElementById('yd-modal');
        if (!modal || !this.isOpen) return;
        modal.classList.remove('active');
        this.isOpen = false;
        if (!silent) { try { history.back(); } catch { /* yoksay */ } }
    },

    goDay(dir) {
        const next = this._addDays(this._viewDay || this.today(), dir);
        if (!this.canLog(next)) return;
        this._viewDay = next;
        this._manualOpen = false;
        this._renderSheet();
    },

    _renderSheet() {
        const sheet = document.getElementById('yd-sheet');
        if (!sheet) return;
        const esc = (v) => this._esc(v);
        const iso = this._viewDay || this.today();
        const today = this.today();
        const list = this.list(iso);
        const tot = this.totals(iso);

        // Kayıtları yer + öğüne göre grupla (eklenme sırasıyla)
        const groups = [];
        const byKey = {};
        for (const e of list) {
            const gk = e.kind === 'manual' ? 'elle' : `${e.grp}`;
            if (!byKey[gk]) {
                byKey[gk] = { title: e.kind === 'manual' ? 'Kendi eklediklerin' : e.place, meal: e.kind === 'manual' ? '' : e.meal, rows: [] };
                groups.push(byKey[gk]);
            }
            byKey[gk].rows.push(e);
        }

        const row = (e) => {
            const kcal = e.kcal ? e.kcal * e.portion : null;
            const i = this.PORTIONS.indexOf(e.portion);
            const sub = [];
            if (e.kind === 'meal' && e.items && e.items.length) sub.push(e.items.join(', '));
            if (e.kcal && e.kcalBy === 'user') sub.push('kaloriyi sen girdin');
            if (e.kcal && e.kind === 'meal' && e.kcalBy !== 'user') sub.push('öğün toplamı');
            return `
                <li class="yd-row">
                    <div class="yd-row-main">
                        <span class="yd-row-name">${esc(e.name)}</span>
                        ${sub.length ? `<span class="yd-row-sub">${esc(sub.join(' · '))}</span>` : ''}
                    </div>
                    <div class="yd-row-side">
                        <span class="yd-row-kcal${kcal ? '' : ' unknown'}">${kcal ? `${this._num(kcal)} kcal` : 'bilinmiyor'}</span>
                        <div class="yd-step" role="group" aria-label="Porsiyon: ${esc(this._portionText(e.portion))}">
                            <button type="button" class="yd-step-btn" data-yd-act="portion" data-yd-id="${esc(e.id)}" data-yd-dir="-1" ${i <= 0 ? 'disabled' : ''} aria-label="Porsiyonu azalt">−</button>
                            <span class="yd-step-val">${esc(this._portionText(e.portion).replace(' porsiyon', ''))}<small>porsiyon</small></span>
                            <button type="button" class="yd-step-btn" data-yd-act="portion" data-yd-id="${esc(e.id)}" data-yd-dir="1" ${i >= this.PORTIONS.length - 1 ? 'disabled' : ''} aria-label="Porsiyonu artır">+</button>
                        </div>
                    </div>
                    <button type="button" class="yd-del" data-yd-act="del" data-yd-id="${esc(e.id)}" aria-label="${esc(e.name)} kaydını sil">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
                    </button>
                </li>`;
        };

        const groupHtml = groups.map(g => {
            const sum = g.rows.reduce((s, e) => s + (e.kcal ? e.kcal * e.portion : 0), 0);
            const unk = g.rows.some(e => !e.kcal);
            return `
                <section class="yd-group">
                    <header class="yd-group-head">
                        <span class="yd-group-title">${esc(g.title)}${g.meal ? ` <em>· ${esc(g.meal)}</em>` : ''}</span>
                        <span class="yd-group-sum">${sum ? `${this._num(sum)} kcal` : ''}${sum && unk ? ' +?' : ''}${!sum && unk ? 'bilinmiyor' : ''}</span>
                    </header>
                    <ul class="yd-rows">${g.rows.map(row).join('')}</ul>
                </section>`;
        }).join('');

        // Son 7 gün
        const week = Array.from({ length: 7 }, (_, i) => this._addDays(today, i - 6));
        const weekTotals = week.map(d => ({ d, ...this.totals(d) }));
        const max = Math.max(1, ...weekTotals.map(w => w.kcal));
        const weekHtml = weekTotals.map(w => {
            const h = w.kcal ? Math.max(8, Math.round((w.kcal / max) * 100)) : (w.count ? 8 : 0);
            const dd = this._dateOf(w.d);
            return `
                <button type="button" class="yd-week-day${w.d === iso ? ' active' : ''}${w.count ? '' : ' empty'}" data-yd-act="day" data-yd-day="${w.d}"
                        aria-label="${esc(this._dayLabel(w.d))}: ${w.count ? (w.known ? `${w.kcal} kcal` : 'kalori bilinmiyor') : 'kayıt yok'}" aria-pressed="${w.d === iso}">
                    <span class="yd-week-val">${w.known ? (w.kcal >= 1000 ? (w.kcal / 1000).toFixed(1).replace('.', ',') + 'k' : w.kcal) : (w.count ? '?' : '')}</span>
                    <span class="yd-week-bar"><span style="height:${h}%"${w.count && !w.known ? ' class="unknown"' : ''}></span></span>
                    <span class="yd-week-name">${w.d === today ? 'Bugün' : this.DAYS_SHORT[dd.getDay()]}</span>
                </button>`;
        }).join('');

        const canPrev = this.canLog(this._addDays(iso, -1));
        const canNext = iso < today;

        sheet.innerHTML = `
            <div class="modal-handle"></div>
            <div class="yd-sheet-head">
                <h3 class="yd-title" id="yd-title">Yediklerim</h3>
                <button type="button" class="yd-close" data-yd-act="close" aria-label="Kapat">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
                </button>
            </div>

            <div class="yd-daynav">
                <button type="button" class="yd-daynav-btn" data-yd-act="prev" ${canPrev ? '' : 'disabled'} aria-label="Önceki gün">‹</button>
                <span class="yd-daynav-label">${esc(this._dayLabel(iso))}</span>
                <button type="button" class="yd-daynav-btn" data-yd-act="next" ${canNext ? '' : 'disabled'} aria-label="Sonraki gün">›</button>
            </div>

            <div class="yd-total${tot.count ? '' : ' empty'}">
                ${tot.count ? `
                    <div class="yd-total-num">${tot.known ? `${this._num(tot.kcal)}<span>kcal</span>` : '<span class="yd-total-unknown">Kalori bilinmiyor</span>'}</div>
                    <div class="yd-total-sub">
                        ${tot.count} kayıt${tot.unknown && tot.known ? ` · <b>${tot.unknown} kaydın kalorisi bilinmiyor</b>, toplama katılmadı` : ''}
                    </div>` : `
                    <div class="yd-empty-icon" aria-hidden="true">🍽️</div>
                    <div class="yd-empty-title">${iso === today ? 'Bugün henüz bir şey eklemedin' : 'Bu gün için kayıt yok'}</div>
                    <div class="yd-empty-text">Menü ekranlarında yediğin yemeklere dokun ya da aşağıdan kendin ekle.</div>`}
            </div>

            ${groupHtml}

            <div class="yd-manual${this._manualOpen ? ' open' : ''}">
                ${this._manualOpen ? `
                    <form class="yd-form" data-yd-form autocomplete="off" novalidate>
                        <label class="yd-field">
                            <span>Ne yedin?</span>
                            <input name="yd-name" type="text" maxlength="80" placeholder="Örn. simit, tost, ayran" enterkeyhint="next">
                        </label>
                        <label class="yd-field yd-field-kcal">
                            <span>Kalori <em>(biliyorsan)</em></span>
                            <input name="yd-kcal" type="text" inputmode="numeric" maxlength="9" placeholder="kcal" enterkeyhint="done">
                        </label>
                        <div class="yd-form-actions">
                            <button type="button" class="yd-btn ghost" data-yd-act="manual-cancel">Vazgeç</button>
                            <button type="submit" class="yd-btn primary">Ekle</button>
                        </div>
                    </form>` : `
                    <button type="button" class="yd-add-manual" data-yd-act="manual" ${this.canLog(iso) ? '' : 'disabled'}>
                        <span aria-hidden="true">＋</span> Listede olmayan bir şey ekle
                    </button>`}
            </div>

            <div class="yd-actions">
                <button type="button" class="yd-btn" data-yd-act="copy" ${tot.count ? '' : 'disabled'}>
                    <span aria-hidden="true">🤖</span> AI'a sormak için kopyala
                </button>
                ${tot.count ? `<button type="button" class="yd-btn ghost danger" data-yd-act="clear">Günü temizle</button>` : ''}
            </div>

            <div class="yd-week" aria-label="Son 7 gün">
                <div class="yd-week-head">Son 7 gün</div>
                <div class="yd-week-grid">${weekHtml}</div>
            </div>

            <p class="yd-foot">
                Kayıtlar yalnızca bu cihazda tutulur, hiçbir yere gönderilmez.
                Kalori yalnızca kurumun yayımladığı yerlerde gösterilir; değerler yaklaşıktır, tıbbi veya diyet tavsiyesi değildir.
            </p>
        `;

        const form = sheet.querySelector('[data-yd-form]');
        if (form) {
            form.addEventListener('submit', (ev) => { ev.preventDefault(); this.addManual(form); });
            const input = form.querySelector('[name="yd-name"]');
            if (input) setTimeout(() => { try { input.focus(); } catch { /* yoksay */ } }, 30);
        }
    },

    // ---------------------------------------------------
    // Kopyala / paylaş (yapay zekâya sormak için)
    // ---------------------------------------------------
    copyText(iso) {
        const list = this.list(iso);
        const tot = this.totals(iso);
        const lines = [];
        lines.push(`${this._dayLabel(iso).replace(' · ', ', ')} yediklerim (ÖğrenciYemek):`);
        for (const e of list) {
            const where = e.kind === 'manual' ? '' : `${e.place}${e.meal ? ` ${e.meal.toLocaleLowerCase('tr')}` : ''}: `;
            const what = e.kind === 'meal' && e.items && e.items.length ? `${e.items.join(', ')}` : e.name;
            const por = e.portion !== 1 ? ` (${this._portionText(e.portion)})` : '';
            const kcal = e.kcal ? ` — ${Math.round(e.kcal * e.portion)} kcal${e.kind === 'meal' ? ' (öğün toplamı)' : ''}${e.kcalBy === 'user' ? ' (benim tahminim)' : ''}` : ' — kalori bilinmiyor';
            lines.push(`- ${where}${what}${por}${kcal}`);
        }
        lines.push('');
        lines.push(tot.known
            ? `Bilinen kalori toplamı: ${tot.kcal} kcal${tot.unknown ? ` (${tot.unknown} kaydın kalorisi bilinmiyor)` : ''}.`
            : 'Kalori değerleri bilinmiyor.');
        lines.push('Kalorisi bilinmeyenleri standart yemekhane porsiyonuna göre tahmin edip günlük toplam kaloriyi ve yaklaşık protein/karbonhidrat/yağ dağılımını hesaplar mısın?');
        return lines.join('\n');
    },

    async copy() {
        const iso = this._viewDay || this.today();
        const text = this.copyText(iso);
        let done = false;
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
                done = true;
            }
        } catch { /* izin yok — yedek yönteme düş */ }
        if (!done) {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.setAttribute('readonly', '');
                ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
                document.body.appendChild(ta);
                ta.select();
                done = document.execCommand('copy');
                ta.remove();
            } catch { done = false; }
        }
        this._track('kopyala', 'gunluk');
        if (done) {
            this.toast('Kopyalandı — ChatGPT, Gemini ya da Claude\'a yapıştırabilirsin');
        } else if (navigator.share) {
            try { await navigator.share({ text }); } catch { /* kullanıcı vazgeçti */ }
        } else {
            this.toast('Kopyalanamadı. Tarayıcın panoya erişime izin vermiyor.');
        }
    },

    // ---------------------------------------------------
    // Bildirim (toast)
    // ---------------------------------------------------
    toast(text, day, withOpen = false, withUndo = false) {
        let el = document.getElementById('yd-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'yd-toast';
            el.className = 'yd-toast';
            el.setAttribute('role', 'status');
            el.setAttribute('aria-live', 'polite');
            document.body.appendChild(el);
        }
        const iso = this._validISO(day) ? day : null;
        const tot = iso ? this.totals(iso) : null;
        const totalText = tot && tot.count
            ? (tot.known ? `${iso === this.today() ? 'Bugün' : this._dayLabel(iso).split(' · ')[0]} ${this._num(tot.kcal)} kcal${tot.unknown ? ' +?' : ''}` : '')
            : '';
        el.innerHTML = `
            <span class="yd-toast-text"><span class="yd-toast-main">${this._esc(text)}</span>${totalText ? `<span class="yd-toast-sub">${this._esc(totalText)}</span>` : ''}</span>
            ${withUndo ? '<button type="button" class="yd-toast-btn" data-yd-act="undo">Geri al</button>' : ''}
            ${withOpen && !this.isOpen ? `<button type="button" class="yd-toast-btn" data-yd-act="open" data-yd-day="${iso || ''}">Günlük</button>` : ''}`;
        el.classList.toggle('above-sheet', this.isOpen);
        el.classList.add('show');
        clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => this.hideToast(), withUndo ? 4500 : 2600);
    },

    hideToast() {
        const el = document.getElementById('yd-toast');
        if (el) el.classList.remove('show');
        clearTimeout(this._toastTimer);
    },

    // ---------------------------------------------------
    // Olaylar
    // ---------------------------------------------------
    _onClick(ev) {
        const el = ev.target.closest('[data-yd-act]');
        if (!el || el.disabled) return;
        const act = el.getAttribute('data-yd-act');
        const key = el.getAttribute('data-yd-key');
        switch (act) {
            case 'item': this.toggleItem(key, Number(el.getAttribute('data-yd-i'))); break;
            case 'all': this.toggleAll(key); break;
            case 'meal': this.toggleMeal(key); break;
            case 'open': ev.preventDefault(); this.open(el.getAttribute('data-yd-day') || undefined); break;
            case 'close': this.close(); break;
            case 'prev': this.goDay(-1); break;
            case 'next': this.goDay(1); break;
            case 'day': this._viewDay = el.getAttribute('data-yd-day'); this._manualOpen = false; this._renderSheet(); break;
            case 'portion': this.setPortion(el.getAttribute('data-yd-id'), Number(el.getAttribute('data-yd-dir'))); break;
            case 'del': this.removeEntry(el.getAttribute('data-yd-id')); break;
            case 'undo': this.undoRemove(); break;
            case 'clear': this.clearDay(); break;
            case 'manual': this._manualOpen = true; this._renderSheet(); break;
            case 'manual-cancel': this._manualOpen = false; this._renderSheet(); break;
            case 'copy': this.copy(); break;
            default: return;
        }
    },

    _onKey(ev) {
        // role="checkbox" satırları klavyeyle de seçilebilsin
        if ((ev.key === ' ' || ev.key === 'Enter') && ev.target && ev.target.matches && ev.target.matches('[data-yd-act="item"]')) {
            ev.preventDefault();
            this._onClick({ target: ev.target, preventDefault() {} });
        }
        if (ev.key === 'Escape' && this.isOpen) this.close();
    },

    init() {
        if (this._inited) return;
        this._inited = true;
        document.addEventListener('click', (e) => this._onClick(e));
        document.addEventListener('keydown', (e) => this._onKey(e));
        window.addEventListener('oy-yedim', () => {
            this.renderHome();
            try { this.sync(document.getElementById('sub-screen') || document); } catch { /* yoksay */ }
            if (this.isOpen) this._renderSheet();
        });
        // Başka sekmede değişirse (aynı cihaz) yeniden oku
        window.addEventListener('storage', (e) => {
            if (e.key !== this.KEY) return;
            this._data = null;
            this._emit();
        });
        // Gece yarısı geçince "Bugün" kartı yeni güne geçsin
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') this.renderHome();
        });
        this.renderHome();
    }
};

window.Yedim = Yedim;
