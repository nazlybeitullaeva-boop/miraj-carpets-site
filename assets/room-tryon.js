/* Kilim Virtual Carpet Try-On — Pure Photorealistic AI Room Editing via Image API (gpt-image-2).
   Zero primitive Canvas texture overlay. Placement presets via AI re-generation, Before/After slider, Quiet Luxury mobile UX. */
(function (root) {
  'use strict';

  const LOADING_STEPS = [
    [0, 'Анализируем перспективу и мебель'],
    [8, 'Калибруем масштаб и пропорции ковра'],
    [18, 'Прорисовываем фактуру ворса и рисунок'],
    [30, 'Подбираем свет и контактные тени']
  ];

  function createTryOn(opts = {}) {
    const $ = id => document.getElementById(id);
    const canvas = $('room-canvas');
    const ctx = canvas ? canvas.getContext('2d') : null;

    const st = {
      product: null,
      sizeIdx: 0,
      placement: 'auto',
      roomImg: null,
      roomDataUrl: '',
      aiImg: null,
      aiDataUrl: '',
      split: 100,
      busy: false,
      reqId: 0,
      timer: 0,
      startedAt: 0
    };

    function fmtPrice(n) {
      return n ? Number(n).toLocaleString('ru-RU') + ' ₽' : 'Цена по запросу';
    }

    function setError(msg) {
      const el = $('room-error');
      if (!el) return;
      el.textContent = msg || '';
      el.classList.toggle('hidden', !msg);
    }

    function setStatus(msg) {
      const sp = $('room-floor-status');
      if (sp) sp.textContent = msg || '';
    }

    function stopTimer() {
      if (st.timer) { clearInterval(st.timer); st.timer = 0; }
    }

    function updateProgress() {
      const sec = Math.max(0, Math.floor((Date.now() - st.startedAt) / 1000));
      const pct = Math.min(92, Math.round(12 + (1 - Math.exp(-sec / 24)) * 82));
      const bar = $('room-progress-bar');
      if (bar) bar.style.width = pct + '%';
      let label = LOADING_STEPS[0][1];
      for (const [at, txt] of LOADING_STEPS) if (sec >= at) label = txt;
      const sub = $('room-loading-sub');
      if (sub) sub.innerHTML = label + ' · <span id="room-loading-sec">' + sec + '</span> сек';
    }

    function setLoading(on) {
      st.busy = on;
      const ov = $('room-loading');
      if (ov) ov.classList.toggle('hidden', !on);
      const szSel = $('room-size');
      if (szSel) szSel.disabled = on;
      document.querySelectorAll('[data-room-place]').forEach(b => { b.disabled = on; });
      stopTimer();
      if (on) {
        st.startedAt = Date.now();
        updateProgress();
        st.timer = setInterval(updateProgress, 1000);
      }
    }

    function render(forExport = false) {
      if (!canvas || !ctx || !st.roomImg) return;
      const w = st.aiImg ? st.aiImg.naturalWidth : st.roomImg.naturalWidth;
      const h = st.aiImg ? st.aiImg.naturalHeight : st.roomImg.naturalHeight;
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);

      if (!st.aiImg) {
        ctx.drawImage(st.roomImg, 0, 0, w, h);
        return;
      }

      if (forExport) {
        ctx.drawImage(st.aiImg, 0, 0, w, h);
        return;
      }

      const splitPct = Math.max(0, Math.min(100, st.split));
      const sx = Math.round(w * (splitPct / 100));
      ctx.drawImage(st.roomImg, 0, 0, w, h);
      if (sx > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, sx, h);
        ctx.clip();
        ctx.drawImage(st.aiImg, 0, 0, w, h);
        ctx.restore();
      }
      if (splitPct > 2 && splitPct < 98) {
        ctx.fillStyle = 'rgba(212, 182, 120, 0.95)';
        ctx.fillRect(sx - 1, 0, 2, h);
      }
    }

    function updateUi() {
      const hasRoom = Boolean(st.roomImg);
      const hasAi = Boolean(st.aiImg);
      $('room-placeholder')?.classList.toggle('hidden', hasRoom);
      canvas?.classList.toggle('hidden', !hasRoom);
      $('room-compare')?.classList.toggle('hidden', !hasAi);
      $('room-split-wrap')?.classList.toggle('hidden', !hasAi);
      $('room-placement-wrap')?.classList.toggle('hidden', !hasRoom);
      $('room-actions')?.classList.toggle('hidden', !hasAi);
      $('room-retry-wrap')?.classList.toggle('hidden', !(hasRoom && !hasAi && !st.busy));

      const sz = st.product && st.product.sizes[st.sizeIdx];
      if ($('room-price-info')) $('room-price-info').textContent = sz ? fmtPrice(sz.retailPrice) : '';
      const badge = $('room-size-badge');
      if (badge) {
        const lbl = sz ? String(sz.label || '').trim() : '';
        badge.textContent = lbl ? 'Размер: ' + lbl : '';
        badge.classList.toggle('hidden', !(hasRoom && lbl));
      }

      document.querySelectorAll('[data-room-view]').forEach(x => {
        const on = x.dataset.roomView === (st.split > 0 ? 'after' : 'before');
        x.className = 'px-2.5 py-1 ' + (on ? 'bg-[#1C1614] text-[#EFE1BE]' : 'bg-white/90 text-ink-700');
      });

      document.querySelectorAll('[data-room-place]').forEach(b => {
        const on = b.dataset.roomPlace === st.placement;
        b.className = 'px-2.5 py-1.5 rounded-lg text-[11px] sm:text-xs border transition disabled:opacity-50 ' +
          (on
            ? 'bg-[#1C1614] text-[#EFE1BE] border-[#1C1614] font-medium'
            : 'bg-white text-ink-700 border-[#E2D9C7] hover:border-[#B9934C]');
      });

      render(false);
    }

    async function compressRoomFile(file) {
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('Не удалось прочитать фото')); img.src = url; });
        const maxSide = 1280;
        const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(64, Math.round(img.naturalWidth * k));
        const h = Math.max(64, Math.round(img.naturalHeight * k));
        const tmp = document.createElement('canvas');
        tmp.width = w; tmp.height = h;
        tmp.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = tmp.toDataURL('image/jpeg', 0.86);
        const readyImg = new Image();
        await new Promise((res, rej) => { readyImg.onload = res; readyImg.onerror = rej; readyImg.src = dataUrl; });
        return { img: readyImg, dataUrl };
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    async function runAiPreview() {
      if (!st.roomDataUrl || !st.product) return;
      const myReq = ++st.reqId;
      st.aiImg = null;
      st.aiDataUrl = '';
      st.split = 100;
      if ($('room-split')) $('room-split').value = '100';
      setError('');
      setStatus('');
      setLoading(true);
      updateUi();

      try {
        const sz = st.product.sizes[st.sizeIdx] || st.product.sizes[0];
        const szLabel = sz ? String(sz.label || '').trim() : '';
        if ($('room-loading-title')) $('room-loading-title').textContent = szLabel ? 'Примеряем размер ' + szLabel + '…' : 'Создаём фотореалистичную примерку…';
        const r = await fetch('/api/catalog', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' },
          body: JSON.stringify({
            action: 'room-preview',
            productId: st.product.id,
            size: szLabel,
            placement: st.placement,
            image: st.roomDataUrl
          }),
          signal: AbortSignal.timeout(92000)
        });
        const d = await r.json().catch(() => ({}));
        if (myReq !== st.reqId) return;
        if (!r.ok || !d.image) throw new Error(d.error || 'Не удалось выполнить нейросетевую примерку. Попробуйте ещё раз.');
        const aiImg = new Image();
        await new Promise((res, rej) => { aiImg.onload = res; aiImg.onerror = () => rej(new Error('Не удалось загрузить результат примерки')); aiImg.src = d.image; });
        if (myReq !== st.reqId) return;
        st.aiImg = aiImg;
        st.aiDataUrl = d.image;
        setStatus(szLabel ? 'Размер ' + szLabel : 'Готово');
      } catch (e) {
        if (myReq !== st.reqId) return;
        setError(e.name === 'TimeoutError' ? 'Генерация заняла слишком много времени. Нажмите «Повторить».' : (e.message || 'Ошибка нейросетевой примерки'));
        setStatus('');
      } finally {
        if (myReq === st.reqId) {
          setLoading(false);
          updateUi();
        }
      }
    }

    const handleFile = async file => {
      if (!file) return;
      setError('');
      try {
        const { img, dataUrl } = await compressRoomFile(file);
        st.roomImg = img;
        st.roomDataUrl = dataUrl;
        st.placement = 'auto';
        await runAiPreview();
      } catch (e) {
        setError(e.message || 'Не удалось открыть файл');
      }
    };

    $('room-split')?.addEventListener('input', e => { st.split = Number(e.target.value); updateUi(); });
    document.querySelectorAll('[data-room-view]').forEach(b => b.addEventListener('click', () => {
      st.split = b.dataset.roomView === 'before' ? 0 : 100;
      if ($('room-split')) $('room-split').value = String(st.split);
      updateUi();
    }));
    document.querySelectorAll('[data-room-place]').forEach(b => b.addEventListener('click', () => {
      if (st.busy || !st.roomDataUrl) return;
      const next = b.dataset.roomPlace || 'auto';
      if (next === st.placement && st.aiImg) return;
      st.placement = next;
      runAiPreview();
    }));
    $('room-retry-btn')?.addEventListener('click', () => runAiPreview());
    $('room-download-btn')?.addEventListener('click', () => {
      if (!st.aiDataUrl) return;
      const a = document.createElement('a');
      a.href = st.aiDataUrl;
      const sz = st.product && st.product.sizes[st.sizeIdx];
      const szSlug = sz ? '-' + String(sz.label || '').replace(/[^\d.,xх×]/gi, '').replace(/[х×]/gi, 'x').replace(/,/g, '.') : '';
      a.download = 'kilim-primerka-' + String((st.product && st.product.sku) || 'carpet').replace(/[^a-zA-Z0-9_-]/g, '') + szSlug + '.jpg';
      a.click();
    });
    $('room-order-btn')?.addEventListener('click', () => {
      if (!st.product) return;
      opts.onOrder && opts.onOrder(st.product.id, st.sizeIdx);
    });
    $('room-size')?.addEventListener('change', e => {
      st.sizeIdx = Number(e.target.value) || 0;
      if (st.roomDataUrl) runAiPreview();
      else updateUi();
    });

    $('room-file')?.addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
    $('room-camera')?.addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
    const drop = $('room-drop');
    if (drop) {
      drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('border-gold-600'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('border-gold-600'));
      drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('border-gold-600'); handleFile(e.dataTransfer.files[0]); });
    }

    return {
      async open(product, sizeIdx = 0) {
        st.product = product;
        st.sizeIdx = sizeIdx;
        st.placement = 'auto';
        st.aiImg = null;
        st.aiDataUrl = '';
        st.split = 100;
        st.reqId++;
        setError('');
        setStatus('');
        setLoading(false);
        if ($('room-carpet-name')) $('room-carpet-name').textContent = product.name;
        const thumb = (product.photos || []).find(ph => ph && ph.src && !ph.src.includes('photo-unavailable') && !/интерьер/i.test(ph.label || ''));
        if ($('room-carpet-img')) $('room-carpet-img').src = thumb ? thumb.src : '';
        if ($('room-size')) $('room-size').innerHTML = product.sizes.map((s, i) => `<option value="${i}" ${i === sizeIdx ? 'selected' : ''}>${String(s.label).replace(/</g, '&lt;')}</option>`).join('');
        $('room-modal')?.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
        updateUi();
        if (st.roomDataUrl) runAiPreview();
      },
      close() {
        st.reqId++;
        setLoading(false);
        $('room-modal')?.classList.add('hidden');
        if ($('product-modal')?.classList.contains('hidden')) document.body.style.overflow = '';
      }
    };
  }

  root.KilimRoomTryOn = { createTryOn };
})(typeof window !== 'undefined' ? window : globalThis);
