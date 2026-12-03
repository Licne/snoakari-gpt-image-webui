let mode = 'gen', files = [], maskFile = null;
let genAbort = null, genJobId = '', genBgNow = false, genBusy = false;
let denoiseReady = false;
const $ = id => document.getElementById(id);
const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
let _toastTimer = null;
function logMsg(msg, isErr){
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('err', !!isErr);
  el.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('show'), isErr ? 3600 : 2600);
}
function uiAlert(title, msg){
  return uiAsk({ title, msg, okText: '知道了', onlyOk: true });
}
const _SA = [76,105,99,110,101].map(c => String.fromCharCode(c)).join('');
window.SA = _SA;
const MODEL_NOTES = {
  'gpt-image-2': '旗舰单模型，画质 low/medium/high',
  'gpt-image-2-2k': '固定 2K 分辨率输出',
  'gpt-image-2-4k': '固定 4K 分辨率输出',
  'gpt-image-2.5': 'Images 2.5 基础版',
  'gpt-image-2.5-flare': '速度优先（比 gpt-image-2 快 2~4 倍），日常首选',
  'gpt-image-2.5-flare-ad': 'Flare 广告变体，适合营销素材',
  'gpt-image-2.5-sunburst': '质量/改图精度优先，多轮编辑更稳，耗时更长',
  'gpt-image-2.5-sunburst-ad': 'Sunburst 广告变体',
  'gpt-image-2.5-ext-2k': '2.5 ext 变体，2K 输出',
  'gpt-image-2.5-ext-4k': '2.5 ext 变体，4K 输出',
  'gpt-image-2.5-flare-2k': 'Flare 高分辨率档（2K）',
  'gpt-image-2.5-flare-4k': 'Flare 高分辨率档（4K）',
  'gpt-image-2.5-sunburst-2k': 'Sunburst 高分辨率档（2K）',
  'gpt-image-2.5-sunburst-4k': 'Sunburst 高分辨率档（4K）',
  'gpt-image-2.6': '最新一代',
  'nano-banana-2.1-1k': 'Google Nano Banana 2.1，1K',
  'nano-banana-2.1-2k': 'Google Nano Banana 2.1，2K',
  'nano-banana-2.1-4k': 'Google Nano Banana 2.1，4K',
  'banana-pro-1k': 'Banana Pro，1K',
  'banana-pro-2k': 'Banana Pro，2K',
  'banana-pro-4k': 'Banana Pro，4K',
  'banana2-1k': 'Banana 2，1K',
  'banana2-2k': 'Banana 2，2K',
  'banana2-4k': 'Banana 2，4K',
  'gemini-3-pro-image-preview': 'Gemini 3 Pro 图像预览版',
  'gemini-3.1-flash-image-preview': 'Gemini 3.1 Flash 图像预览版（快）',
  'grok-imagine-image': 'Grok 图像生成',
  'grok-imagine-image-2.0': 'Grok Imagine 2.0',
  'grok-imagine-image-quality': 'Grok Imagine 高质量版',
  'grok-4.7-build-fast': 'Grok 4.7 快速构建版'
};

(async function init(){
  const cfg = await (await fetch('/api/config')).json();
  $('groupSel').innerHTML = (cfg.groups||[]).map(g => `<option value="${escHtml(g)}">${escHtml(g)}</option>`).join('');
  $('groupSel').value = cfg.group || '';
  let m0 = savedOrDefault('model', cfg.model);
  if (!(cfg.models||[]).includes(m0)) m0 = cfg.model;
  if (!(cfg.models||[]).includes(m0)) m0 = (cfg.models||[])[0] || '';
  $('model').innerHTML = (cfg.models||[]).map(m => `<option value="${escHtml(m)}">${escHtml(m)}</option>`).join('');
  $('model').value = m0;
  const ratioMap = {};
  $('sizeRatio').innerHTML = `<option value="auto">auto（自动）</option>`
    + (cfg.size_groups || []).filter(g => g[0] !== '自动').map(g => {
      ratioMap[g[0]] = g[1].map(it => it[0]);
      return `<option value="${g[0]}">${g[0]}</option>`; }).join('')
    + `<option value="custom">自定义…</option>`;
  window.RATIO_MAP = ratioMap;
  $('sizeTier').innerHTML = ['1K','2K','4K'].map((t,i)=>`<option value="${i}">${t}</option>`).join('');
  $('n').innerHTML = Array.from({length:10},(_,i)=>`<option>${i+1}</option>`).join('');
  $('quality').innerHTML = cfg.qualities.map(q => `<option value="${q}">${q==='auto'?'auto（默认）':q}</option>`).join('');
  $('background').innerHTML = cfg.backgrounds.map(b => `<option value="${b}">${b==='auto'?'auto（默认）':b==='transparent'?'transparent（透明底）':'opaque（不透明）'}</option>`).join('');
  $('format').innerHTML = cfg.formats.map(f => `<option value="${f}">${f==='png'?'png（默认）':f}</option>`).join('');
  $('moderation').innerHTML = cfg.moderations.map(m => `<option value="${m}">${m==='auto'?'auto（默认）':m}</option>`).join('');

  // 恢复上次参数（浏览器本地记忆）
  try{
    const saved = JSON.parse(localStorage.getItem('gptImageParams') || '{}');
    if (saved.size && saved.sizeRatio === undefined){
      if (saved.size === 'auto'){ saved.sizeRatio = 'auto'; }
      else {
        for (const [r, vals] of Object.entries(window.RATIO_MAP || {})){
          const i = vals.indexOf(saved.size);
          if (i >= 0){ saved.sizeRatio = r; saved.sizeTier = String(i); break; }
        }
      }
    }
    ['sizeRatio','sizeTier','customSize','n','quality','background','format','moderation','prompt'].forEach(k=>{
      if (saved[k] !== undefined && $(k)) $(k).value = saved[k];
    });
    if (saved.comp !== undefined){ $('comp').value = saved.comp; }
  }catch(e){}

  $('model').value = m0;
  denoiseReady = !!cfg.denoise_ready;
  onModelChange(); onSizeChange(); onFormatChange();
  updatePromptCnt();
  loadHistory();
  refreshHistColl();
  refreshJobs();
})();

function savedOrDefault(k, d){ try{ return JSON.parse(localStorage.getItem('gptImageParams')||'{}')[k] ?? d; }catch(e){ return d; } }

function setMode(m){
  mode = m;
  $('tabGen').classList.toggle('active', m==='gen');
  $('tabEdit').classList.toggle('active', m==='edit');
  $('editBox').style.display = m==='edit' ? '' : 'none';
  $('background').disabled = (m==='edit');
  $('background').parentElement && ($('background').title = m==='edit' ? '背景参数仅文生图支持' : '');
}

function modelSeries(m){
  m = (m || '').toLowerCase();
  if (m.startsWith('gpt-image')) return 'gpt';
  if (m.includes('banana') || m.includes('gemini')) return 'banana';
  return 'other';
}
function onModelChange(){
  const m = $('model').value;
  const s = modelSeries(m);
  const lite = s !== 'gpt';   // 非 gpt-image 系列：仅支持 尺寸/张数 等基础参数
  $('quality').disabled = lite;
  if (lite) $('quality').value = 'auto';
  $('outSect').style.display = lite ? 'none' : '';
  if (lite){ $('background').value = 'auto'; $('format').value = 'png'; $('moderation').value = 'auto'; }
  let note = MODEL_NOTES[m] || '';
  if (lite) note += (note ? '　' : '') + (s === 'banana'
    ? 'nano-banana / gemini 系列：仅支持尺寸、张数等基础参数（画质/背景/格式/审核不适用，已自动隐藏）'
    : '该系列：仅支持尺寸、张数等基础参数（画质/背景/格式/审核不适用，已自动隐藏）');
  $('modelHint').textContent = note;
}
function onSizeChange(){
  const r = $('sizeRatio').value;
  const custom = r === 'custom';
  $('customSizeBox').style.display = custom ? '' : 'none';
  $('sizeTier').style.display = (custom || r === 'auto') ? 'none' : '';
  $('sizeHint').textContent = custom
    ? '自定义尺寸需满足：宽高均为 16 的倍数、宽高比 1:3~3:1；最长边与总像素不限制，能否生效由上游模型决定'
    : '';
}
function onFormatChange(){
  const f = $('format').value;
  $('compBox').style.display = (f==='jpeg'||f==='webp') ? '' : 'none';
  if (f==='jpeg' && $('background').value==='transparent'){
    $('background').value = 'auto';
  }
}
$('comp').oninput = () => $('compVal').textContent = $('comp').value;
function updatePromptCnt(){
  const el = $('promptCnt');
  if (el) el.textContent = $('prompt').value.length;
}
function clearPrompt(){
  $('prompt').value = '';
  updatePromptCnt();
  persistParams();
  $('prompt').focus();
}
$('prompt').addEventListener('input', () => { updatePromptCnt(); persistParams(); });
$('prompt').addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter'){ e.preventDefault(); generate(); }
});
document.addEventListener('paste', e => {
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  const imgs = [];
  for (const it of items){
    if (it.kind === 'file' && it.type.startsWith('image/')){
      const f = it.getAsFile();
      if (f) imgs.push(f);
    }
  }
  if (!imgs.length) return;
  e.preventDefault();
  if (mode !== 'edit') setMode('edit');
  addFiles(imgs);
  logMsg(`已粘贴 ${imgs.length} 张参考图`);
});
$('model').onchange = onModelChange;
$('sizeRatio').onchange = onSizeChange; $('sizeTier').onchange = onSizeChange;
$('format').onchange = onFormatChange;

function persistParams(){
  const p = { mode, model:$('model').value, sizeRatio:$('sizeRatio').value, sizeTier:$('sizeTier').value,
    customSize:$('customSize').value, n:$('n').value, quality:$('quality').value,
    background:$('background').value, format:$('format').value,
    moderation:$('moderation').value, comp:$('comp').value, prompt:$('prompt').value };
  localStorage.setItem('gptImageParams', JSON.stringify(p));
}

function removeFile(i){
  const [rem] = files.splice(i, 1);
  if (rem && rem.url && rem.url.startsWith('blob:')) URL.revokeObjectURL(rem.url);
  renderThumbs();
}
function clearMask(){
  if (maskFile && maskFile.url && maskFile.url.startsWith('blob:')) URL.revokeObjectURL(maskFile.url);
  maskFile = null;
  renderMask();
}
function renderThumbs(){
  $('thumbs').innerHTML = files.map((f,i)=>`<div class="thumb"><img src="${f.url}" onclick="lbShow(this.src)"><b onclick="removeFile(${i})">×</b></div>`).join('');
}
function renderMask(){
  $('thumbMask').innerHTML = maskFile ? `<div class="thumb"><img src="${maskFile.url}" onclick="lbShow(this.src)"><b onclick="clearMask()">×</b></div>` : '';
}
let lbList = [], lbIdx = -1;
const _metaMap = new Map();
function lbClose(){ $('lb').style.display = 'none'; $('lbPrompt').style.display = 'none'; lbList = []; lbIdx = -1; }
function lbShow(u){
  lbList = []; lbIdx = -1;
  $('lbImg').src = u;
  $('lbPrev').style.display = 'none';
  $('lbNext').style.display = 'none';
  $('lbBar').style.display = 'none';
  $('lbPrompt').style.display = 'none';
  $('lb').style.display = 'flex';
}
function lbOpenEl(imgEl){
  const box = imgEl.closest('#results, #history, #mgMain');
  const imgs = box ? [...box.querySelectorAll('img[data-full]')] : [imgEl];
  lbList = imgs.map(el => {
    const cardEl = el.closest('[data-name]');
    const dimsEl = cardEl && cardEl.querySelector('.dims');
    return {
      url: el.dataset.full,
      name: cardEl ? (cardEl.dataset.name || '') : '',
      fav: cardEl ? cardEl.classList.contains('fav') : false,
      dims: dimsEl ? dimsEl.textContent : '',
      isTrash: (el.dataset.full || '').startsWith('/trash/')
    };
  });
  lbIdx = Math.max(0, imgs.indexOf(imgEl));
  lbRenderCur();
  $('lb').style.display = 'flex';
}
function lbRenderCur(){
  const cur = lbList[lbIdx];
  if (!cur) return;
  $('lbImg').src = cur.url;
  const multi = lbList.length > 1;
  $('lbPrev').style.display = multi ? 'flex' : 'none';
  $('lbNext').style.display = multi ? 'flex' : 'none';
  if (cur.name && !cur.isTrash){
    $('lbBar').style.display = 'flex';
    const cardEl = document.querySelector('.card[data-name="' + CSS.escape(cur.name) + '"]');
    if (cardEl) cur.fav = cardEl.classList.contains('fav');
    const meta = _metaMap.get(cur.name);
    const dnTag = (meta && meta.denoised_from)
      ? (meta.denoise_mode === 'precise' ? ' [精修降噪]' : ' [降噪]')
      : (/_denoise_pro(?:-\d+)?\./i.test(cur.name) ? ' [精修降噪]' : (/_denoise(?:-\d+)?\./i.test(cur.name) ? ' [降噪]' : ''));
    $('lbInfo').textContent = cur.name + dnTag + (cur.dims && cur.dims !== '…' ? ' · ' + cur.dims : '')
      + (multi ? ` (${lbIdx + 1}/${lbList.length})` : '');
    const fb = $('lbFavBtn');
    fb.textContent = cur.fav ? '★ 已收藏' : '☆ 收藏';
    fb.classList.toggle('on', cur.fav);
    const db = $('lbDenoiseBtn'), pb = $('lbPreciseBtn');
    if (db) db.style.display = denoiseReady ? '' : 'none';
    if (pb) pb.style.display = denoiseReady ? '' : 'none';
    const pEl = $('lbPrompt'), rBtn = $('lbReuseBtn');
    if (meta && meta.prompt){
      const tags = [meta.mode === 'edit' ? '改图' : '文生图', meta.model, meta.size,
        meta.quality && meta.quality !== 'auto' ? '画质 ' + meta.quality : '',
        meta.denoised_from ? '降噪自 ' + meta.denoised_from : ''].filter(Boolean).join(' · ');
      pEl.innerHTML = `<span class="lbMetaTag">${escHtml(tags)}</span>${escHtml(meta.prompt)}`;
      pEl.style.display = '';
      if (rBtn) rBtn.style.display = '';
    } else if (meta && meta.denoised_from){
      pEl.innerHTML = `<span class="lbMetaTag">${meta.denoise_mode === 'precise' ? '精修降噪' : '快速降噪'} · 源自 ${escHtml(meta.denoised_from)}</span>`;
      pEl.style.display = '';
      if (rBtn) rBtn.style.display = 'none';
    } else {
      pEl.style.display = 'none';
      if (rBtn) rBtn.style.display = 'none';
    }
  } else {
    $('lbBar').style.display = 'none';
    $('lbPrompt').style.display = 'none';
  }
}
function lbStep(d){
  if (lbList.length <= 1) return;
  lbIdx = (lbIdx + d + lbList.length) % lbList.length;
  lbRenderCur();
}
function lbFav(){ const cur = lbList[lbIdx]; if (cur && cur.name) toggleFav(cur.name); }
function lbQuote(){ const cur = lbList[lbIdx]; if (cur && cur.name){ addAsInput(cur.url, cur.name); lbClose(); } }
function lbExport(){ const cur = lbList[lbIdx]; if (cur && cur.name) exportImage(cur.name); }
function lbReuse(){
  const cur = lbList[lbIdx];
  const meta = cur && cur.name ? _metaMap.get(cur.name) : null;
  if (!meta) return;
  applyMeta(meta);
  lbClose();
}
function lbTrash(){
  const cur = lbList[lbIdx];
  if (!cur || !cur.name) return;
  moveToTrash(cur.name).then(ok => {
    if (!ok) return;
    lbList.splice(lbIdx, 1);
    if (!lbList.length){ lbClose(); return; }
    lbIdx = Math.min(lbIdx, lbList.length - 1);
    lbRenderCur();
  });
}
function applyMeta(meta){
  if (meta.prompt !== undefined){ $('prompt').value = meta.prompt; updatePromptCnt(); }
  if (meta.model){
    const opts = [...$('model').options].map(o => o.value);
    if (opts.includes(meta.model)){ $('model').value = meta.model; onModelChange(); }
  }
  if (meta.size){
    if (meta.size === 'auto'){ $('sizeRatio').value = 'auto'; }
    else {
      let matched = false;
      for (const [r, vals] of Object.entries(window.RATIO_MAP || {})){
        const i = vals.indexOf(meta.size);
        if (i >= 0){ $('sizeRatio').value = r; $('sizeTier').value = String(i); matched = true; break; }
      }
      if (!matched){ $('sizeRatio').value = 'custom'; $('customSize').value = meta.size; }
    }
    onSizeChange();
  }
  if (meta.n) $('n').value = String(meta.n);
  if (meta.quality && !$('quality').disabled) $('quality').value = meta.quality;
  if (meta.background && !$('background').disabled) $('background').value = meta.background;
  if (meta.output_format){ $('format').value = meta.output_format; onFormatChange(); }
  if (meta.moderation) $('moderation').value = meta.moderation;
  persistParams();
  if (mgViewVisible()) showView('ws');
  logMsg('已复用提示词与生成参数');
}

/* ---------- 隐私遮罩 ---------- */
let maskOn = localStorage.getItem('gptImageMask') === '1';
function syncMaskBtn(){
  [$('maskToggle'), $('maskToggleMg')].filter(Boolean).forEach(b => {
    b.textContent = '遮罩：' + (maskOn ? '开' : '关');
    b.classList.toggle('on', maskOn);
  });
}
function toggleMask(){
  maskOn = !maskOn;
  localStorage.setItem('gptImageMask', maskOn ? '1' : '0');
  document.body.classList.toggle('masked', maskOn);
  document.querySelectorAll('img[data-full]')
    .forEach(i => i.classList.toggle('masked', maskOn));
  syncMaskBtn();
}
syncMaskBtn();
if (maskOn) document.body.classList.add('masked');
const drop = $('drop'), fileInput = $('file');
drop.onclick = () => fileInput.click();
drop.ondragover = e => { e.preventDefault(); drop.classList.add('on'); };
drop.ondragleave = () => drop.classList.remove('on');
drop.ondrop = e => { e.preventDefault(); drop.classList.remove('on'); addFiles(e.dataTransfer.files); };
fileInput.onchange = () => { addFiles(fileInput.files); fileInput.value=''; };
function addFiles(list){
  for (const f of list){
    if (files.length >= 16) break;
    files.push({ name:f.name, mime:f.type||'image/png', url:URL.createObjectURL(f), file:f });
  }
  renderThumbs();
}
async function addAsInput(url, name){
  if (files.length >= 16){ logMsg('输入图片已达上限（16 张）', true); return; }
  try{
    const blob = await (await fetch(url)).blob();
    const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    const f = new File([blob], name || ('input.' + ext), { type: blob.type || 'image/png' });
    files.push({ name:f.name, mime:f.type, url:URL.createObjectURL(f), file:f });
    if (mode !== 'edit') setMode('edit');
    if (mgViewVisible()) showView('ws');
    persistParams(); renderThumbs();
    logMsg('已加入改图参考图');
  }catch(e){ logMsg('引用失败：' + e, true); }
}
async function exportImage(name){
  const j = await post('/api/export', { name }).catch(() => ({error:'请求失败'}));
  if (j.error) return logMsg('导出失败：' + j.error, true);
  logMsg('已导出到 exports/，文件夹已打开');
}
const dropMask = $('dropMask'), fileMask = $('fileMask');
dropMask.onclick = () => fileMask.click();
fileMask.onchange = () => {
  const f = fileMask.files[0];
  if (f){
    if (maskFile && maskFile.url && maskFile.url.startsWith('blob:')) URL.revokeObjectURL(maskFile.url);
    maskFile = { name:f.name, mime:f.type||'image/png', url:URL.createObjectURL(f), file:f };
  }
  fileMask.value = '';
  renderMask();
};

// ---------------- 蒙版绘制（点击“绘制蒙版”按钮） ----------------
let mBase = null, mStroke = null, mCtx = null, sCtx = null, mPainting = false;
let mTool = 'brush', mUndo = [];
function setMaskTool(t){
  mTool = t === 'eraser' ? 'eraser' : 'brush';
  if ($('mToolBrush')) $('mToolBrush').classList.toggle('on', mTool === 'brush');
  if ($('mToolErase')) $('mToolErase').classList.toggle('on', mTool === 'eraser');
}
function syncMaskUndo(){
  const btn = $('mUndoBtn');
  if (btn) btn.disabled = mUndo.length === 0;
}
function pushMaskUndo(){
  if (!sCtx || !mStroke) return;
  try{
    mUndo.push(sCtx.getImageData(0, 0, mStroke.width, mStroke.height));
    if (mUndo.length > 20) mUndo.shift();
    syncMaskUndo();
  }catch(e){}
}
function undoMaskCanvas(){
  if (!sCtx || !mUndo.length) return;
  const snap = mUndo.pop();
  sCtx.globalCompositeOperation = 'source-over';
  sCtx.putImageData(snap, 0, 0);
  syncMaskUndo();
  redrawMask();
}
function openMaskEditor(){
  if (!files.length){ logMsg('请先上传至少一张原图，再绘制蒙版', true); return; }
  const img = new Image();
  img.onload = () => {
    const cv = $('maskCv'), w = img.naturalWidth, h = img.naturalHeight;
    cv.width = w; cv.height = h;
    mBase = document.createElement('canvas'); mBase.width = w; mBase.height = h;
    mBase.getContext('2d').drawImage(img, 0, 0);
    mStroke = document.createElement('canvas'); mStroke.width = w; mStroke.height = h;
    sCtx = mStroke.getContext('2d');
    sCtx.strokeStyle = '#ff4040'; sCtx.lineCap = 'round'; sCtx.lineJoin = 'round';
    mCtx = cv.getContext('2d');
    mUndo = [];
    setMaskTool('brush');
    syncMaskUndo();
    redrawMask();
    $('maskModal').style.display = 'flex';
  };
  img.src = files[0].url;
}
function redrawMask(){
  if (!mCtx) return;
  const cv = $('maskCv');
  mCtx.clearRect(0, 0, cv.width, cv.height);
  mCtx.drawImage(mBase, 0, 0);
  mCtx.globalAlpha = 0.55; mCtx.drawImage(mStroke, 0, 0); mCtx.globalAlpha = 1;
}
function maskPos(e){
  const cv = $('maskCv'), r = cv.getBoundingClientRect();
  return { x:(e.clientX - r.left) * cv.width / r.width,
           y:(e.clientY - r.top) * cv.height / r.height };
}
$('maskCv').addEventListener('pointerdown', e => {
  if (!sCtx) return;
  pushMaskUndo();
  mPainting = true;
  const p = maskPos(e);
  sCtx.globalCompositeOperation = mTool === 'eraser' ? 'destination-out' : 'source-over';
  sCtx.lineWidth = +$('brushSize').value;
  sCtx.beginPath(); sCtx.moveTo(p.x, p.y); sCtx.lineTo(p.x + 0.01, p.y); sCtx.stroke();
  redrawMask();
});
$('maskCv').addEventListener('pointermove', e => {
  if (!mPainting || !sCtx) return;
  const p = maskPos(e);
  sCtx.globalCompositeOperation = mTool === 'eraser' ? 'destination-out' : 'source-over';
  sCtx.lineWidth = +$('brushSize').value;
  sCtx.lineTo(p.x, p.y); sCtx.stroke();
  redrawMask();
});
window.addEventListener('pointerup', () => mPainting = false);
$('brushSize').oninput = () => $('brushVal').textContent = $('brushSize').value;
function clearMaskCanvas(){
  if (!sCtx) return;
  pushMaskUndo();
  sCtx.clearRect(0, 0, mStroke.width, mStroke.height);
  redrawMask();
}
function closeMaskEditor(){ $('maskModal').style.display = 'none'; }
function saveMaskEditor(){
  if (!mStroke){ closeMaskEditor(); return; }
  const out = document.createElement('canvas');
  out.width = mStroke.width; out.height = mStroke.height;
  const octx = out.getContext('2d');
  octx.fillStyle = '#000'; octx.fillRect(0, 0, out.width, out.height);
  octx.globalCompositeOperation = 'destination-out';
  octx.drawImage(mStroke, 0, 0);
  out.toBlob(b => {
    const f = new File([b], 'mask-drawn.png', { type:'image/png' });
    if (maskFile && maskFile.url && maskFile.url.startsWith('blob:')) URL.revokeObjectURL(maskFile.url);
    maskFile = { name:'mask-drawn.png', mime:'image/png', url:URL.createObjectURL(f), file:f };
    renderMask();
    closeMaskEditor();
  }, 'image/png');
}

async function fileToB64(f){
  return new Promise((res, rej) => { const r = new FileReader();
    r.onload = () => res(r.result.split(',')[1]); r.onerror = rej; r.readAsDataURL(f); });
}

function currentSize(){
  const r = $('sizeRatio').value;
  if (r === 'auto') return 'auto';
  if (r === 'custom'){
    const v = ($('customSize').value || '').trim().toLowerCase();
    return v || 'auto';
  }
  const vals = (window.RATIO_MAP || {})[r] || [];
  return vals[+($('sizeTier').value || 0)] || 'auto';
}

let bgPollTimer = null;
function toBackground(){
  // 通知服务端进入后台面板，再断开前端 fetch（AbortController 只影响浏览器等待，服务端任务继续）
  genBgNow = true;
  if (genJobId) fetch('/api/jobs/background', { method:'POST',
    headers:{'Content-Type':'application/json'}, body: JSON.stringify({job_id: genJobId}) }).catch(()=>{});
  if (genAbort) genAbort.abort();
  $('go').disabled = false; $('go').textContent = '生成（约 60~90 秒 / 张）';
  $('toBgBtn').style.display = 'none';
  $('status').className = 'status';
  $('status').textContent = '任务已转入后台：' + (genJobId||'');
  toggleJobsPanel(true); refreshJobs();
}
function toggleJobsPanel(show){
  const panel = $('jobsPanel');
  const next = show === undefined ? (panel.style.display === 'none') : !!show;
  panel.style.display = next ? '' : 'none';
  if (next) refreshJobs();
  if (bgPollTimer){ clearInterval(bgPollTimer); bgPollTimer = null; }
  if (next) bgPollTimer = setInterval(refreshJobs, 3000);
}
async function refreshJobs(force){
  try{
    const j = await (await fetch('/api/jobs', {cache:'no-store'})).json();
    const jobs = j.jobs || [];
    let running = 0;
    $('jobsList').innerHTML = jobs.map(t => {
      const stMap = {running:['run','进行中'], done:['ok','已完成'], failed:['fail','失败'], cancelled:['can','已中止']};
      const isDl = t.status === 'running' && t.phase === 'downloading';
      let dlTxt = '下载中…';
      if (isDl && t.dl_bytes != null){
        const mb = t.dl_bytes/1048576;
        dlTxt = t.dl_total ? `下载中 ${mb.toFixed(1)}/${(t.dl_total/1048576).toFixed(1)} MB` : `下载中 已收 ${mb.toFixed(1)} MB`;
      }
      const [cls, label] = isDl ? ['dl', dlTxt] : (stMap[t.status] || ['can', t.status]);
      if (t.status === 'running') running++;
      const tstr = t.status === 'running'
        ? '已等 ' + Math.round((Date.now()/1000 - t.t0)) + ' 秒'
        : (t.elapsed || 0) + ' 秒';
      const imgs = (t.images||[]).length ? `，${t.images.length} 张已入库` : '';
      const jidEsc = escHtml(t.id);
      const jidJs = mgEsc(t.id);
      return `<div class="jobItem">
        <div class="jTop">
          <span class="${cls}">● ${escHtml(label)}</span>
          <span class="jid">${jidEsc}</span>
          ${t.status==='failed' ? `<a class="retry" href="javascript:void(0)" onclick="retryJob('${jidJs}')" title="用原参数重新生成">重试</a>` : ''}
          <a class="del" href="javascript:void(0)" onclick="jobX('${jidJs}','${mgEsc(t.status)}')" title="${t.status==='running'?'中止任务':'从列表移除'}">✕</a>
        </div>
        <div class="jMid">${t.mode==='edit'?'改图':'文生图'} · ${escHtml(t.model)} · ${escHtml(t.size)} · ${escHtml(tstr)}${imgs}</div>
        ${t.error ? `<div class="jErr">${escHtml(t.error.slice(0,80))}</div>` : ''}
        <div class="jSub">${escHtml(t.pshow||'')}</div>
      </div>`;
    }).join('') || '<div class="jobItem" style="color:var(--muted)">暂无任务</div>';
    $('jobsRun').textContent = running;
    const jb = $('jobsBadge'), jbtn = $('jobsToggleBtn');
    if (jb) jb.textContent = running > 0 ? running : jobs.length;
    if (jbtn) jbtn.classList.toggle('hasRun', running > 0);
    // 有新完成任务时刷一次历史（修复：原条件写反，恰在新完成时跳过；seenDone 未声明抛错被吞）
    window.seenDone = window.seenDone || {};
    const hasNew = jobs.some(t => t.status==='done' && !window.seenDone[t.id]);
    if (running === 0 && hasNew) loadHistory();
    jobs.forEach(t => { if (t.status==='done') window.seenDone[t.id] = 1; });
    if (running === 0 && bgPollTimer){ clearInterval(bgPollTimer); bgPollTimer = null; }
  }catch(e){ /* 面板静默 */ }
}
function refreshJobsNow(){ refreshJobs(true); loadHistory(); }  // 面板「刷新」：任务列表 + 历史一起刷新
async function clearJobs(){
  await fetch('/api/jobs/clear', { method:'POST' });
  refreshJobs();
}
async function cancelJob(jid){
  await fetch('/api/cancel', { method:'POST',
    headers:{'Content-Type':'application/json'}, body: JSON.stringify({job_id: jid}) });
  refreshJobs();
  setTimeout(refreshJobs, 800);  // 服务端感知断开需要片刻，补刷一次
  setTimeout(refreshJobs, 2500);
}
async function retryJob(jid){
  const r = await (await fetch('/api/jobs/retry', { method:'POST',
    headers:{'Content-Type':'application/json'}, body: JSON.stringify({job_id: jid}) })).json();
  if (r.error){ logMsg('重试失败：' + r.error, true); return; }
  refreshJobs();
}
function jobX(jid, status){
  if (status === 'running'){ cancelJob(jid); return; }
  // 已结束的任务：从列表移除
  fetch('/api/jobs/delete', { method:'POST',
    headers:{'Content-Type':'application/json'}, body: JSON.stringify({job_id: jid}) })
    .then(() => refreshJobs()).catch(() => {});
}
function stopGenerate(){
  if (genJobId){
    fetch('/api/cancel', { method:'POST',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify({job_id: genJobId}) }).catch(()=>{});
  }
  if (genAbort) genAbort.abort();
}

async function generate(){
  if (genAbort){ stopGenerate(); return; }
  if (genBusy) return;   // 参数准备中（改图需编码大图），防快速连点重复提交
  genBusy = true;
  try {   // 包住全流程：任何路径结束（校验早退/中止/完成）都解除互斥
  const prompt = $('prompt').value.trim();
  const st = $('status');
  st.className = 'status'; st.textContent = '';
  if (!prompt){ st.className='status err'; st.textContent='请先填写提示词'; return; }
  if (mode==='edit' && !files.length){ st.className='status err'; st.textContent='改图模式请先上传至少一张图片'; return; }
  const size = currentSize();
  if (size !== 'auto' && !/^\d{1,5}x\d{1,5}$/.test(size) && !['1024x1024','1024x1536','1536x1024','2048x1152','3840x2160'].includes(size)){
    st.className='status err'; st.textContent='自定义尺寸格式应为 WxH，例如 2048x1152'; return; }

  persistParams();
  const payload = {
    mode, prompt,
    model: $('model').value,
    size,
    n: +$('n').value,
    quality: $('quality').value,
    background: (mode==='gen' && $('background').value) || '',
    output_format: $('format').value,
    output_compression: +$('comp').value,
    moderation: $('moderation').value,
    images: [], mask: null
  };
  if (mode==='edit'){
    for (const f of files) payload.images.push({ name:f.name, mime:f.mime, data:await fileToB64(f.file) });
    if (maskFile) payload.mask = { name:maskFile.name, mime:maskFile.mime, data:await fileToB64(maskFile.file) };
  }

  genAbort = new AbortController();
  genJobId = 'job-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  payload.job_id = genJobId;
  $('go').textContent = '中止生成';
  $('toBgBtn').style.display = '';
  st.textContent = '正在请求中，再次点击按钮可中止本次请求……';
  const t0 = Date.now();
  const timer = setInterval(() => { st.textContent = `正在请求中，已等待 ${((Date.now()-t0)/1000).toFixed(0)} 秒……`; }, 1000);
  try{
    const r = await fetch('/api/generate', { method:'POST',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload), signal: genAbort.signal });
    const j = await r.json();
    clearInterval(timer);
    if (j.error){ st.className='status err';
      st.textContent = '生成失败：' + j.error + (j.detail ? '\n' + j.detail : ''); return; }
    st.textContent = `完成 · ${j.model} · ${j.size} · 耗时 ${j.elapsed}s` + (j.usage ? ` · 用量 ${JSON.stringify(j.usage)}` : '');
    (j.images || []).forEach(im => { if (im.name && im.meta) _metaMap.set(im.name, im.meta); });
    $('results').innerHTML = j.images.map(im => card(im)).join('');
    bindCard(); loadHistory();
  }catch(e){
    clearInterval(timer);
    if (e && e.name === 'AbortError'){ st.className='status';
      st.textContent = genBgNow ? '任务已转入后台，进度见右侧面板' : '已中止本次请求'; }
    else { st.className='status err'; st.textContent = '请求异常：' + e + '（服务是否还在运行？）'; }
  }finally{ $('go').disabled = false; $('go').textContent = '生成（约 60~90 秒 / 张）'; genAbort = null;
    $('toBgBtn').style.display = 'none';
    if (genBgNow){ toggleJobsPanel(true); } else { refreshJobs(); }
    genBgNow = false; }
  } finally { genBusy = false; }
}

/* ---------- 客户端缩略图缓存（IndexedDB + 限流解码，解决 2K/4K 大图滚动卡顿） ---------- */
const _THUMB_PX = 360;
const _thumbMem = new Map();       // key -> { url, w, h }
let _thumbDbP = null;
function _thumbDb(){
  if (_thumbDbP) return _thumbDbP;
  _thumbDbP = new Promise(res => {
    try{
      const req = indexedDB.open('gptImageThumbs', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('t');
      req.onsuccess = () => res(req.result);
      req.onerror = () => res(null);
    }catch(e){ res(null); }
  });
  return _thumbDbP;
}
async function _thumbGet(key){
  if (_thumbMem.has(key)) return _thumbMem.get(key);
  const db = await _thumbDb();
  if (!db) return null;
  return new Promise(res => {
    try{
      const tx = db.transaction('t', 'readonly');
      const r = tx.objectStore('t').get(key);
      r.onsuccess = () => {
        const v = r.result;
        if (v && v.blob){
          const item = { url: URL.createObjectURL(v.blob), w: v.w, h: v.h };
          _thumbMem.set(key, item);
          res(item);
        } else res(null);
      };
      r.onerror = () => res(null);
    }catch(e){ res(null); }
  });
}
async function _thumbPut(key, blob, w, h){
  const item = { url: URL.createObjectURL(blob), w, h };
  _thumbMem.set(key, item);
  const db = await _thumbDb();
  if (db){
    try{
      const tx = db.transaction('t', 'readwrite');
      tx.objectStore('t').put({ blob, w, h }, key);
    }catch(e){}
  }
  return item;
}
const _thumbQueue = [];
let _thumbRunning = 0;
function _thumbKick(){
  while (_thumbRunning < 2 && _thumbQueue.length){
    const img = _thumbQueue.shift();
    if (!img || !img.isConnected || img.dataset.thumbDone) continue;
    _thumbRunning++;
    _thumbLoadOne(img).finally(() => { _thumbRunning--; _thumbKick(); });
  }
}
async function _thumbLoadOne(img){
  const key = img.dataset.tkey, full = img.dataset.full;
  if (!full || img.dataset.thumbDone) return;
  const cached = key ? await _thumbGet(key) : null;
  if (cached){
    if (!img.isConnected) return;
    img.dataset.thumbDone = '1';
    img.src = cached.url;
    const host = img.closest('.card, .mgRow');
    const dims = host && host.querySelector('.dims');
    if (dims && cached.w) dims.textContent = cached.w + '×' + cached.h;
    return;
  }
  try{
    const resp = await fetch(full);
    const blob = await resp.blob();
    const bmp = await createImageBitmap(blob);
    const w = bmp.width, h = bmp.height;
    const scale = Math.min(1, _THUMB_PX / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
    const cv = document.createElement('canvas');
    cv.width = tw; cv.height = th;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, tw, th);
    bmp.close();
    const tblob = await new Promise(r => cv.toBlob(b => r(b), 'image/webp', 0.82))
               || await new Promise(r => cv.toBlob(b => r(b), 'image/jpeg', 0.82));
    if (tblob && key){
      const item = await _thumbPut(key, tblob, w, h);
      if (img.isConnected){
        img.dataset.thumbDone = '1';
        img.src = item.url;
        const host = img.closest('.card, .mgRow');
        const dims = host && host.querySelector('.dims');
        if (dims) dims.textContent = w + '×' + h;
      }
      return;
    }
  }catch(e){}
  if (img.isConnected){ img.dataset.thumbDone = '1'; img.src = full; }
}
const _thumbObs = ('IntersectionObserver' in window) ? new IntersectionObserver(entries => {
  for (const en of entries){
    if (!en.isIntersecting) continue;
    const img = en.target;
    _thumbObs.unobserve(img);
    if (img.dataset.thumbDone) continue;
    const key = img.dataset.tkey;
    if (key && _thumbMem.has(key)){
      const c = _thumbMem.get(key);
      img.dataset.thumbDone = '1';
      img.src = c.url;
      const host = img.closest('.card, .mgRow');
      const dims = host && host.querySelector('.dims');
      if (dims && c.w) dims.textContent = c.w + '×' + c.h;
    } else {
      _thumbQueue.push(img);
      _thumbKick();
    }
  }
}, { rootMargin: '360px 0px' }) : null;
function _tkey(im){ return (im.name || '') + '|' + (im.size || 0) + '|' + Math.round(im.mtime || 0); }

function card(im, useThumb){
  if (im.name && im.meta) _metaMap.set(im.name, im.meta);
  const kb = im.size ? (im.size/1024).toFixed(0)+' KB' : '';
  const n = escHtml(im.name||''), nJs = mgEsc(im.name||'');
  const u = escHtml(im.url||''), uJs = mgEsc(im.url||'');
  const tk = useThumb ? escHtml(_tkey(im)) : '';
  const cached = useThumb && _thumbMem.get(_tkey(im));
  const imgAttr = useThumb
    ? (cached ? `src="${cached.url}" data-thumb-done="1"` : `data-tkey="${tk}"`)
    : `src="${u}"`;
  const dimTxt = cached && cached.w ? `${cached.w}×${cached.h}` : '…';
  const tip = im.meta && im.meta.prompt ? ` title="${escHtml(im.meta.prompt.slice(0, 180))}"` : '';
  const isPro = Boolean((im.meta && im.meta.denoise_mode === 'precise') || /_denoise_pro(?:-\d+)?\./i.test(im.name || ''));
  const isDn = isPro || Boolean((im.meta && im.meta.denoised_from) || /_denoise(?:-\d+)?\./i.test(im.name || ''));
  const dnTag = isDn
    ? `<span class="dnTag${isPro ? ' pro' : ''}" title="${escHtml(im.meta && im.meta.denoised_from ? '降噪自 ' + im.meta.denoised_from : '降噪生成图')}">${isPro ? '精修' : '降噪'}</span>`
    : '';
  const dnBtn = denoiseReady
    ? `<div class="dnActs"><button type="button" class="denoiseBtn" onclick="event.stopPropagation();denoiseImage('${nJs}', this)" title="一键快速降噪（保留原图）">✦ 降噪</button><button type="button" class="denoiseBtn pro" onclick="event.stopPropagation();openPreciseDenoise('${nJs}','${uJs}', this)" title="打开 denoise-webui 精细编辑，导出后自动回传">◎ 精确降噪</button></div>`
    : '';
  return `<div class="card${im.fav?' fav':''}" data-name="${n}">
    <div class="cardImgWrap">
      <img ${imgAttr} data-full="${u}" loading="lazy" decoding="async"${tip}>
      <button type="button" class="trashBtn" onclick="event.stopPropagation();moveToTrash('${nJs}')" title="移入回收站">🗑</button>
      <button type="button" class="favStar" onclick="event.stopPropagation();toggleFav('${nJs}')" title="${im.fav?'取消收藏':'收藏'}">${im.fav?'★':'☆'}</button>
      ${dnBtn}
    </div>
    <div class="meta"><span class="metaName">${dnTag}<span class="fname">${n}</span></span><span><span class="dims">${dimTxt}</span>${kb?' · '+kb:''}</span></div>
    <div class="ops">
      <a href="javascript:void(0)" onclick="renameImage('${nJs}')">重命名</a>
      <a href="javascript:void(0)" onclick="addAsInput('${uJs}','${nJs}')">引用</a>
      <a href="javascript:void(0)" onclick="exportImage('${nJs}')">导出</a>
    </div></div>`;
}
function bindCard(root){
  (root || document).querySelectorAll('img[data-full]').forEach(img=>{
    if (maskOn) img.classList.add('masked');
    if (img.classList.contains('mgThumb')){
      img.onclick = () => { if (maskOn) img.classList.toggle('masked'); };
      img.ondblclick = () => lbOpenEl(img);
    } else {
      img.onclick = () => {
        if (maskOn){ img.classList.toggle('masked'); return; }
        lbOpenEl(img);
      };
      img.ondblclick = () => lbOpenEl(img);
    }
    if (img.dataset.tkey && !img.dataset.thumbDone){
      if (_thumbObs) _thumbObs.observe(img);
      else { _thumbQueue.push(img); _thumbKick(); }
      return;
    }
    const host = img.closest('.card, .mgRow') || img.parentElement;
    const dims = host && host.querySelector('.dims');
    if (dims && dims.textContent === '…'){
      const set = () => { if (img.naturalWidth) dims.textContent = img.naturalWidth + '×' + img.naturalHeight; };
      if (img.complete && img.naturalWidth) set(); else img.addEventListener('load', set);
    }
  });
}

let favOnly = false;
let _histItems = [], _histShown = 0;
const _HIST_PAGE = 36;
const _histMoreObs = ('IntersectionObserver' in window) ? new IntersectionObserver(entries => {
  if (entries.some(e => e.isIntersecting) && _histShown < _histItems.length) renderHistMore();
}, { rootMargin: '400px 0px' }) : null;
function renderHistMore(){
  const box = $('history');
  const oldMore = box.querySelector('.histMore');
  if (oldMore){ if (_histMoreObs) _histMoreObs.unobserve(oldMore); oldMore.remove(); }
  const slice = _histItems.slice(_histShown, _histShown + _HIST_PAGE);
  if (slice.length){
    const wrap = document.createElement('div');
    wrap.innerHTML = slice.map(im => card(im, true)).join('');
    const nodes = [...wrap.children];
    nodes.forEach(n => box.appendChild(n));
    _histShown += slice.length;
    nodes.forEach(n => bindCard(n));
  }
  const rest = _histItems.length - _histShown;
  if (rest > 0){
    const more = document.createElement('div');
    more.className = 'histMore';
    more.innerHTML = `<button onclick="renderHistMore()">正在加载更多（剩余 ${rest} 张）</button>`;
    box.appendChild(more);
    if (_histMoreObs) _histMoreObs.observe(more);
  }
}
async function loadHistory(){
  try{
    const params = [];
    if (favOnly) params.push('fav=1');
    const cid = $('histColl') ? $('histColl').value : '';
    if (cid) params.push('cid=' + encodeURIComponent(cid));
    const items = await (await fetch('/api/history' + (params.length ? '?' + params.join('&') : ''))).json();
    if (items.error){ $('history').innerHTML = '<div class="empty">' + escHtml(items.error) + '</div>'; return; }
    if (_histMoreObs) _histMoreObs.disconnect();
    _histItems = items || [];
    _histItems.forEach(im => { if (im.name && im.meta) _metaMap.set(im.name, im.meta); });
    _histShown = 0;
    const box = $('history');
    box.innerHTML = '';
    if (!_histItems.length){
      box.innerHTML = `<div class="empty">${favOnly ? '收藏夹为空' : '暂无历史记录'}</div>`;
      return;
    }
    renderHistMore();
  }catch(e){ $('history').innerHTML = '<div class="empty">历史加载失败</div>'; }
}
function toggleFavOnly(){
  favOnly = !favOnly;
  $('favOnlyBtn').classList.toggle('on', favOnly);
  loadHistory();
}

function post(url, body){
  return fetch(url, { method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body) }).then(r => r.json());
}
function toggleFav(name){
  const first = document.querySelector('.card[data-name="' + CSS.escape(name) + '"]');
  const curFav = first ? first.classList.contains('fav')
    : (lbList[lbIdx] && lbList[lbIdx].name === name ? lbList[lbIdx].fav : false);
  post('/api/fav', { name, fav: !curFav }).then(j => {
    if (j.error) return logMsg('收藏失败：' + j.error, true);
    document.querySelectorAll('.card[data-name="' + CSS.escape(name) + '"]').forEach(el => {
      el.classList.toggle('fav', j.fav);
      const star = el.querySelector('.favStar');
      if (star){ star.textContent = j.fav ? '★' : '☆'; star.title = j.fav ? '取消收藏' : '收藏'; }
    });
    if ($('lb').style.display === 'flex' && lbList[lbIdx] && lbList[lbIdx].name === name){
      lbList[lbIdx].fav = j.fav;
      lbRenderCur();
    }
    if (mgViewVisible()) mgRender();
  }).catch(e => logMsg('收藏失败：' + e, true));
}
async function renameImage(name){
  const to = await uiAsk({ title:'重命名图片', msg:'需带图片扩展名，如 my-asset.png', value:name });
  if (!to || to === name) return;
  post('/api/rename', { name, to }).then(j => {
    if (j.error) return logMsg('重命名失败：' + j.error, true);
    // 同名卡片可能出现在工作区/历史/作品管理（含从历史添加的选择卡），各元素做防御式更新
    document.querySelectorAll('.card[data-name="' + CSS.escape(name) + '"]').forEach(el => {
      el.dataset.name = j.name;
      const meta = el.querySelector('.meta .fname') || el.querySelector('.meta span'); if (meta) meta.textContent = j.name;
      const img = el.querySelector('img');
      if (img){ img.src = j.url; img.dataset.full = j.url; }
      const dl = el.querySelector('a[download]');
      if (dl){ dl.href = j.url; dl.setAttribute('download', j.name); }
      el.querySelectorAll('a[onclick], button[onclick]').forEach(a => {
        a.setAttribute('onclick', (a.getAttribute('onclick')||'').split(name).join(j.name));
      });
    });
    if (_metaMap.has(name)){ _metaMap.set(j.name, _metaMap.get(name)); _metaMap.delete(name); }
    loadHistory();
    logMsg('已重命名为 ' + j.name);
  }).catch(e => logMsg('重命名失败：' + e, true));
}
async function moveToTrash(name){
  const j = await post('/api/trash/move', { name }).catch(() => ({ error: '请求失败' }));
  if (j.error){ logMsg('移入回收站失败：' + j.error, true); return false; }
  document.querySelectorAll('.card[data-name="' + CSS.escape(name) + '"]').forEach(el => el.remove());
  _histItems = _histItems.filter(im => im.name !== name);
  if (mgViewVisible()) mgRender();
  logMsg('已移入回收站（可在作品管理中还原）');
  return true;
}
async function denoiseImage(name, btn){
  if (btn && btn.disabled) return;
  const oldTxt = btn ? btn.textContent : '';
  const wrap = btn && btn.closest('.dnActs');
  if (btn){ btn.disabled = true; btn.textContent = '降噪中…'; }
  if (wrap) wrap.classList.add('busy');
  logMsg('正在降噪处理中（首次运行需下载模型，请稍候）…');
  try{
    const j = await post('/api/denoise/run', { name }).catch(() => ({ error: '请求失败' }));
    if (j.error){ logMsg('降噪失败：' + j.error, true); return; }
    if (j.name && j.meta) _metaMap.set(j.name, j.meta);
    loadHistory();
    if ($('lb').style.display === 'flex' && lbIdx >= 0){
      lbList.splice(lbIdx + 1, 0, { url: j.url, name: j.name, fav: false, dims: '', isTrash: false });
      lbIdx++;
      lbRenderCur();
    }
    logMsg(`降噪完成：${j.name}（耗时 ${j.elapsed}s）`);
  } finally {
    if (btn){ btn.disabled = false; btn.textContent = oldTxt; }
    if (wrap) wrap.classList.remove('busy');
  }
}
function lbDenoise(){
  const cur = lbList[lbIdx];
  if (cur && cur.name) denoiseImage(cur.name, $('lbDenoiseBtn'));
}
async function copyImgToClipboard(url){
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') return false;
  try{
    const blob = await (await fetch(url)).blob();
    let pngBlob = blob;
    if (blob.type !== 'image/png'){
      const bmp = await createImageBitmap(blob);
      const cv = document.createElement('canvas');
      cv.width = bmp.width; cv.height = bmp.height;
      cv.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close();
      pngBlob = await new Promise(r => cv.toBlob(b => r(b), 'image/png'));
    }
    if (!pngBlob) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    return true;
  }catch(e){ return false; }
}
let _preciseTimer = null, _preciseCursor = 0;
function startPrecisePoll(cursor){
  _preciseCursor = cursor || 0;
  if (_preciseTimer) clearInterval(_preciseTimer);
  _preciseTimer = setInterval(async () => {
    try{
      const j = await (await fetch('/api/denoise/poll?since=' + _preciseCursor, { cache: 'no-store' })).json();
      if (j.items && j.items.length){
        _preciseCursor = j.cursor;
        j.items.forEach(it => { if (it.name && it.meta) _metaMap.set(it.name, it.meta); });
        loadHistory();
        const last = j.items[j.items.length - 1];
        logMsg(`精确降噪已自动回传：${last.name}`);
      }
      if (!j.active){ clearInterval(_preciseTimer); _preciseTimer = null; }
    }catch(e){}
  }, 2000);
}
async function openPreciseDenoise(name, url, btn){
  if (btn && btn.disabled) return;
  const oldTxt = btn ? btn.textContent : '';
  const wrap = btn && btn.closest('.dnActs');
  if (btn){ btn.disabled = true; btn.textContent = '启动中…'; }
  if (wrap) wrap.classList.add('busy');
  try{
    const [copied, j] = await Promise.all([
      copyImgToClipboard(url),
      post('/api/denoise/open', { name }).catch(() => ({ error: '请求失败' })),
    ]);
    if (j.error){ logMsg('打开精确降噪失败：' + j.error, true); return; }
    window.open(j.url, '_blank');
    startPrecisePoll(j.cursor);
    logMsg(copied
      ? '已复制原图到剪贴板：在降噪页按 Ctrl+V 导入，导出后自动回传'
      : '已打开精确降噪页：导入编辑后导出将自动回传');
  } finally {
    if (btn){ btn.disabled = false; btn.textContent = oldTxt; }
    if (wrap) wrap.classList.remove('busy');
  }
}
function lbPreciseDenoise(){
  const cur = lbList[lbIdx];
  if (cur && cur.name) openPreciseDenoise(cur.name, cur.url, $('lbPreciseBtn'));
}


/* ---------- 中转站分组管理 ---------- */
let editGroups = [], editActive = '', gi = 0;
function closeSettings(){ $('settingsModal').style.display = 'none'; }
async function openSettings(){
  try{
    const [s, dn] = await Promise.all([
      fetch('/api/groups').then(r => r.json()),
      fetch('/api/denoise/status').then(r => r.json()).catch(() => null),
    ]);
    editGroups = (s.groups||[]).map(g => ({ name:g.name, base_url:g.base_url, api_key:'',
      has_key:g.has_key, key_masked:g.key_masked, models:(g.models||[]).slice(), proxy:g.proxy||'' }));
    editActive = s.active || '';
    gi = Math.max(0, editGroups.findIndex(g => g.name === editActive));
    renderGroupEditor();
    if (dn) renderDenoiseSettings(dn);
  }catch(e){ logMsg('读取分组失败：' + e, true); }
  $('settingsModal').style.display = 'flex';
}
function renderDenoiseSettings(dn){
  if ($('dnDir')) $('dnDir').value = dn.dir || '';
  if ($('dnMethod')){
    $('dnMethod').innerHTML = (dn.methods || []).map(m =>
      `<option value="${escHtml(m.id)}">${escHtml(m.label)}</option>`).join('');
    $('dnMethod').value = dn.method || 'esrgan60_l0';
  }
  if ($('dnL0')) $('dnL0').value = dn.l0 !== undefined ? String(dn.l0) : '0.001';
  if ($('dnStatus')){
    $('dnStatus').textContent = dn.ready ? `状态：✓ ${dn.message}` : `状态：${dn.message || '未就绪'}`;
    $('dnStatus').style.color = dn.ready ? 'var(--acc)' : (dn.configured ? '#f87171' : '');
  }
}
async function saveDenoiseSettings(){
  const dir = ($('dnDir') ? $('dnDir').value : '').trim();
  const method = $('dnMethod') ? $('dnMethod').value : 'esrgan60_l0';
  const l0 = ($('dnL0') ? $('dnL0').value : '0.001').trim();
  const j = await post('/api/denoise/config', { dir, method, l0 }).catch(() => ({ error: '请求失败' }));
  if (j.error){
    if ($('dnStatus')){ $('dnStatus').textContent = '保存失败：' + j.error; $('dnStatus').style.color = '#f87171'; }
    return;
  }
  denoiseReady = !!(j.status && j.status.ready);
  if (j.status) renderDenoiseSettings(j.status);
  loadHistory();
  logMsg(denoiseReady ? '降噪插件已启用' : '降噪配置已保存');
}
function toggleKeyVis(){
  const inp = $('grpKey'), btn = $('grpKeyEye');
  if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  if (btn) btn.textContent = show ? '🙈' : '👁';
}
function renderGroupEditor(){
  $('setGroup').innerHTML = editGroups.map((g,i) =>
    `<option value="${i}">${escHtml(g.name)}${g.name===editActive?'（当前）':''}</option>`).join('');
  $('setGroup').value = gi;
  const g = editGroups[gi] || {};
  $('grpName').value = g.name || '';
  $('grpUrl').value = g.base_url || '';
  $('grpKey').value = '';
  $('grpKey').type = 'password';
  if ($('grpKeyEye')) $('grpKeyEye').textContent = '👁';
  $('keyMasked').textContent = g.has_key ? `（已存 ${g.key_masked}，留空不改）` : '（未设置密钥）';
  $('grpProxy').value = g.proxy || '';
  $('grpModels').value = (g.models || []).join('\n');
  $('setStatus').textContent = '';
}
function collectEditor(){
  const g = editGroups[gi];
  if (!g) return;
  g.name = $('grpName').value.trim();
  g.base_url = $('grpUrl').value.trim();
  const k = $('grpKey').value.trim();
  if (k){ g.api_key = k; g.has_key = true; g.key_masked = k.slice(0,6) + '****' + k.slice(-4); }
  g.proxy = $('grpProxy').value.trim();
  g.models = $('grpModels').value.split('\n').map(s => s.trim()).filter(Boolean);
}
function onSetGroupChange(){
  collectEditor();   // 先把当前组输入框里未保存的编辑收进 editGroups
  gi = parseInt($('setGroup').value, 10) || 0;
  renderGroupEditor();
}
function newGroup(){
  collectEditor();
  editGroups.push({ name:'新分组' + (editGroups.length+1), base_url:'', api_key:'',
    has_key:false, key_masked:'', models:[], proxy:'' });
  gi = editGroups.length - 1;
  renderGroupEditor();
}
async function delGroup(){
  if (editGroups.length <= 1){ setErr('至少保留一个分组'); return; }
  const ok = await uiAsk({ title:'删除分组', msg:`删除分组「${editGroups[gi].name}」？不会删除任何图片`, okText:'删除', danger:true });
  if (!ok) return;
  editGroups.splice(gi, 1);
  gi = Math.min(gi, editGroups.length - 1);
  renderGroupEditor();
}
function setErr(msg){ $('setStatus').className='status err'; $('setStatus').textContent = msg; }
async function fetchModels(){
  collectEditor();
  const g = editGroups[gi];
  if (!g.base_url){ setErr('请先填写中转站地址'); return; }
  $('setStatus').className='status'; $('setStatus').textContent = '正在拉取模型列表……';
  const j = await post('/api/models', { name: g.name, base_url: g.base_url,
    api_key: g.api_key, proxy: g.proxy });
  if (j.error){ setErr('拉取失败：' + j.error); return; }
  g.models = j.models;
  $('grpModels').value = j.models.join('\n');
  const lat = j.latency_ms != null ? ` · 延迟 ${j.latency_ms}ms（零 Token 消耗）` : '';
  $('setStatus').textContent = `已拉取 ${j.models.length} 个模型${lat}（尚未保存，请点「保存全部分组」）`;
}
async function saveAllGroups(silent){
  collectEditor();
  for (const g of editGroups){
    if (!g.name){ if(!silent) setErr('分组名称不能为空'); return null; }
    if (!g.base_url.startsWith('http')){ if(!silent) setErr(`分组「${g.name}」地址需以 http(s):// 开头`); return null; }
    if (!g.has_key && !g.api_key){ if(!silent) setErr(`分组「${g.name}」未填写密钥`); return null; }
  }
  const j = await post('/api/groups', { groups: editGroups });
  if (j.error){ if(!silent) setErr('保存失败：' + j.error); return null; }
  editActive = j.active;
  await refreshHeader();
  if (!silent){
    $('setStatus').className='status'; $('setStatus').textContent = '已保存 ✓';
    renderGroupEditor();
  }
  return j;
}
async function useGroup(){
  const saved = await saveAllGroups(true);
  if (!saved) return;
  const j = await post('/api/group/switch', { name: editGroups[gi].name, current_model: $('model').value });
  if (j.error){ setErr('切换失败：' + j.error); return; }
  editActive = j.group;
  await refreshHeader();
  applyModels(j.models, j.model);
  $('setStatus').className='status'; $('setStatus').textContent = `已切换到「${j.group}」✓`;
  setTimeout(closeSettings, 700);
}
async function switchGroupHeader(){
  const name = $('groupSel').value;
  const j = await post('/api/group/switch', { name, current_model: $('model').value });
  if (j.error){ logMsg('切换失败：' + j.error, true); await refreshHeader(); return; }
  applyModels(j.models, j.model);
  logMsg(`已切换到分组「${j.group}」`);
}
async function refreshHeader(){
  try{
    const s = await (await fetch('/api/groups')).json();
    $('groupSel').innerHTML = (s.groups||[]).map(g => `<option value="${escHtml(g.name)}">${escHtml(g.name)}</option>`).join('');
    $('groupSel').value = s.active || '';
  }catch(e){}
}
function applyModels(models, model){
  const list = models || [];
  $('model').innerHTML = list.map(m => `<option value="${escHtml(m)}">${escHtml(m)}</option>`).join('');
  $('model').value = list.includes(model) ? model : (list[0] || '');
  onModelChange();
}


/* ==================== 作品管理（收藏夹） ==================== */
let mgOpenId = null;
let mgLayout = localStorage.getItem('mgLayout') || 'list';
let mgPicking = false;
let mgSel = new Set();
let mgDataCache = null;       // 当前打开的收藏夹 id；null = 列表视图
function mgViewVisible(){ return $('mgView') && $('mgView').style.display !== 'none'; }

function showView(v){
  document.body.classList.toggle('mgmode', v === 'mg');
  $('wsView').style.display = v === 'ws' ? '' : 'none';
  $('mgView').style.display = v === 'mg' ? '' : 'none';
  if (v === 'mg') mgRender();
}

async function mgData(){
  return (await (await fetch('/api/collections')).json());
}
async function refreshHistColl(){
  try{
    const s = await mgData();
    const sel = $('histColl');
    const cur = sel.value;
    sel.innerHTML = '<option value="">全部（不筛选）</option>'
      + (s.collections || []).map(c => `<option value="${escHtml(c.id)}">${escHtml(c.name)}${c.is_default ? '（默认）' : ''}</option>`).join('');
    sel.value = (s.collections || []).some(c => c.id === cur) ? cur : '';
  }catch(e){ /* 静默 */ }
}

let mgTrashItems = [];
async function mgRender(){
  const [s, tr] = await Promise.all([
    mgData(),
    fetch('/api/trash').then(r => r.json()).catch(() => [])
  ]);
  mgDataCache = s;
  mgTrashItems = Array.isArray(tr) ? tr : [];
  if (s.error){ $('mgSide').innerHTML = '<div class="empty">' + escHtml(s.error) + '</div>';
                $('mgMain').innerHTML = ''; return; }
  if (mgOpenId && mgOpenId !== '__trash__' && !(s.collections || []).some(c => c.id === mgOpenId)) mgOpenId = null;
  mgRenderSide(s);
  await mgRenderMain(s);
}

function mgEsc(s){
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/&/g, '&amp;').replace(/"/g, '&quot;')
                        .replace(/'/g, "\\'").replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function mgRenderSide(s){
  const cols = s.collections || [];
  const def = cols.find(c => c.is_default);
  const rest = cols.filter(c => !c.is_default);
  const item = c => `
    <div class="mgSideItem${c.id === mgOpenId ? ' sel' : ''}" onclick="mgOpen('${mgEsc(c.id)}')">
      <div class="mgSideTop">
        <span class="mgSideName">${c.is_default ? '⭐' : '📁'} ${escHtml(c.name)}${c.is_default ? '<em>默认</em>' : ''}</span>
        <span class="mgSideCount">${c.count}</span>
      </div>
      <div class="mgSideOps">
        <a title="重命名" href="javascript:void(0)" onclick="event.stopPropagation();mgRename('${mgEsc(c.id)}','${mgEsc(c.name)}')">✎ 重命名</a>
        <a title="导出" href="javascript:void(0)" onclick="event.stopPropagation();mgExport('${mgEsc(c.id)}')">⬇ 导出</a>
        <a title="导出包" href="javascript:void(0)" onclick="event.stopPropagation();mgExportZip('${mgEsc(c.id)}')">📦 导出包</a>
        ${c.is_default ? '' : `<a title="删除" href="javascript:void(0)" class="mgDel" onclick="event.stopPropagation();mgDelete('${mgEsc(c.id)}','${mgEsc(c.name)}')">✕ 删除</a>`}
      </div>
    </div>`;
  $('mgSide').innerHTML = `
    <div class="mgSideBtns">
      <button onclick="mgCreate()">＋ 新建合集</button>
      <button onclick="mgImportZip()">导入包</button>
      <button onclick="mgExport('all')">导出全部</button>
    </div>
    <div class="mgSideList">
      ${def ? item(def) + '<div class="mgSideLabel">合集</div>' + (rest.map(item).join('') || '<div class="empty mgSideEmpty">还没有合集</div>') : '<div class="empty">还没有收藏夹</div>'}
      <div class="mgSideLabel">回收站</div>
      <div class="mgSideItem${mgOpenId === '__trash__' ? ' sel' : ''}" onclick="mgOpen('__trash__')">
        <div class="mgSideTop">
          <span class="mgSideName">🗑 回收站</span>
          <span class="mgSideCount">${mgTrashItems.length}</span>
        </div>
      </div>
    </div>`;
}

async function mgRenderMain(s){
  if (mgOpenId === '__trash__') return mgRenderTrash();
  const c = (s.collections || []).find(x => x.id === mgOpenId);
  if (!c){
    $('mgMain').innerHTML = '<div class="empty">← 从左侧选择一个收藏夹，或点「＋ 新建合集」创建</div>';
    return;
  }
  if (mgPicking) return mgRenderPicker(s, c);
  const items = await (await fetch('/api/history?cid=' + encodeURIComponent(c.id))).json();
  const imgs = items.error ? [] : items;
  $('mgMain').innerHTML = `
    <div class="mgDetailHead">
      <span class="mgName">${c.is_default ? '⭐' : '📁'} ${escHtml(c.name)}${c.is_default ? ' <em>默认</em>' : ''} · ${imgs.length} 张</span>
      <div class="mgBtns">
        ${mgLayBtnHtml()}
        <button onclick="mgImportImages('${mgEsc(c.id)}')">导入图片</button>
        <button onclick="mgStartPicker('${mgEsc(c.id)}')">从历史添加</button>
      </div>
    </div>
    ${mgRenderImgs(imgs, c.id, false)}`;
  bindCard();
}

function mgLayBtnHtml(){
  return `<button title="${mgLayout === 'list' ? '切换为平铺' : '切换为列表'}" onclick="mgToggleLayout()">${mgLayout === 'list' ? '⊞ 平铺' : '☰ 列表'}</button>`;
}

function mgRenderImgs(imgs, cid, pick){
  const emptyTxt = pick ? '没有可添加的图片' : '收藏夹是空的：用「导入图片」或「从历史添加」加入素材';
  const kb = im => im.size ? ' · ' + (im.size/1024).toFixed(0) + ' KB' : '';
  const cidJs = mgEsc(cid);
  const thumbAttr = im => {
    const tk = _tkey(im), c = _thumbMem.get(tk);
    return { attr: c ? `src="${c.url}" data-thumb-done="1"` : `data-tkey="${escHtml(tk)}"`,
             dim: c && c.w ? `${c.w}×${c.h}` : '…' };
  };
  if (mgLayout === 'grid'){
    const body = imgs.map(im => {
      const sel = mgSel.has(im.name);
      const n = escHtml(im.name), nJs = mgEsc(im.name), u = escHtml(im.url), uJs = mgEsc(im.url);
      const th = thumbAttr(im);
      return `
      <div class="card${pick ? ' pick' : ''}${pick && sel ? ' picksel' : ''}" data-name="${n}">
        <div class="cardImgWrap">
          <img class="mgThumb" ${th.attr} data-full="${u}" loading="lazy" decoding="async" title="双击放大预览">
        </div>
        <div class="meta"><span>${n}</span><span><span class="dims">${th.dim}</span>${kb(im)}</span></div>
        ${pick ? `<div class="ops">
          <a href="javascript:void(0)" class="mgPickAct${sel ? ' on' : ''}" onclick="mgToggleSel('${nJs}')">${sel ? '✓ 已选' : '选择'}</a>
        </div>` : `<div class="ops">
          <a href="javascript:void(0)" onclick="addAsInput('${uJs}','${nJs}')">引用</a>
          <a href="javascript:void(0)" onclick="exportImage('${nJs}')">导出</a>
          <a href="javascript:void(0)" class="mgDel" onclick="mgRemoveItem('${cidJs}','${nJs}')">移出</a>
        </div>`}
      </div>`;}).join('');
    return `<div class="grid mgGrid">${body || '<div class="empty">' + emptyTxt + '</div>'}</div>`;
  }
  const body = imgs.map(im => {
    const sel = mgSel.has(im.name);
    const n = escHtml(im.name), nJs = mgEsc(im.name), u = escHtml(im.url), uJs = mgEsc(im.url);
    const th = thumbAttr(im);
    return `
    <div class="mgRow${pick ? ' pick' : ''}${pick && sel ? ' picksel' : ''}" data-name="${n}">
      <img class="mgThumb" ${th.attr} data-full="${u}" loading="lazy" decoding="async" title="双击放大预览">
      <span class="mgRowName">${n}</span>
      ${pick ? `<span class="mgPickZone${sel ? ' on' : ''}" onclick="mgToggleSel('${nJs}')">${sel ? '✓ 已选' : '选择'}</span>`
        : `<span class="mgRowInfo"><span class="dims">${th.dim}</span>${kb(im)}</span>
      <span class="mgRowOps">
        <a href="javascript:void(0)" onclick="addAsInput('${uJs}','${nJs}')">引用</a>
        <a href="javascript:void(0)" onclick="exportImage('${nJs}')">导出</a>
        <a href="javascript:void(0)" class="mgDel" onclick="mgRemoveItem('${cidJs}','${nJs}')">移出</a>
      </span>`}
    </div>`;}).join('');
  return `<div class="mgList">${body || '<div class="empty">' + emptyTxt + '</div>'}</div>`;
}

function mgToggleLayout(){
  mgLayout = mgLayout === 'list' ? 'grid' : 'list';
  localStorage.setItem('mgLayout', mgLayout);
  mgRenderMain(mgDataCache);
}

async function mgStartPicker(cid){
  mgPicking = true;
  mgSel = new Set();
  const s = await mgData();
  mgDataCache = s;
  mgRenderMain(s);
}

async function mgRenderPicker(s, c){
  const q = mgPickFav ? '?fav=1' : '';
  const all = await (await fetch('/api/history' + q)).json();
  const inCol = await (await fetch('/api/history?cid=' + encodeURIComponent(c.id))).json();
  const inSet = new Set((inCol.error ? [] : inCol).map(x => x.name));
  const imgs = (all.error ? [] : all).filter(im => !inSet.has(im.name));
  $('mgMain').innerHTML = `
    <div class="mgDetailHead">
      <span class="mgName">从历史添加到「${escHtml(c.name)}」· 已选 ${mgSel.size} 张</span>
      <div class="mgBtns">
        ${mgLayBtnHtml()}
        <button id="mgPickFavBtn" onclick="mgTogglePickFav()" title="只显示星标收藏的图片">${mgPickFav ? '★ 只看收藏' : '☆ 只看收藏'}</button>
        <button onclick="mgPickCancel()">返回</button>
        <button id="mgPickAdd" onclick="mgPickAdd('${mgEsc(c.id)}')">添加所选（${mgSel.size}）</button>
      </div>
    </div>
    ${imgs.length ? mgRenderImgs(imgs, c.id, true) : '<div class="empty">没有可添加的图片（其余已在合集中）</div>'}`;
  bindCard();
}
let mgPickFav = false;
function mgTogglePickFav(){
  mgPickFav = !mgPickFav;
  mgRender();
}

function mgToggleSel(name){
  if (mgSel.has(name)) mgSel.delete(name); else mgSel.add(name);
  const on = mgSel.has(name);
  const row = [...document.querySelectorAll('#mgMain .mgRow[data-name],#mgMain .card[data-name]')]
    .find(r => r.dataset.name === name);
  if (row){
    row.classList.toggle('picksel', on);
    const act = row.querySelector('.mgPickAct, .mgPickZone');
    if (act){ act.textContent = on ? '✓ 已选' : '选择'; act.classList.toggle('on', on); }
  }
  const btn = $('mgPickAdd');
  if (btn) btn.textContent = `添加所选（${mgSel.size}）`;
  const head = document.querySelector('#mgMain .mgDetailHead .mgName');
  if (head) head.textContent = head.textContent.replace(/已选 \d+ 张/, `已选 ${mgSel.size} 张`);
}

async function mgPickAdd(cid){
  if (!mgSel.size){ mgPickCancel(); return; }  // 未选图时与「返回」同逻辑
  let ok = 0;
  const fail = [];
  for (const name of mgSel){
    const j = await post('/api/collections/item', { id: cid, name, add: true });
    if (j.error) fail.push(name); else ok++;
  }
  mgPicking = false;
  mgSel.clear();
  refreshHistColl();
  mgRender();
  if (fail.length) uiAlert('部分添加失败', fail.join('\n'));
  else logMsg('已添加 ' + ok + ' 张');
}

function mgPickCancel(){
  mgPicking = false;
  mgSel.clear();
  mgRender();
}

function mgOpen(cid){ mgPicking = false; mgSel.clear(); mgOpenId = cid; mgRender(); }

function mgRenderTrash(){
  const imgs = mgTrashItems || [];
  const kb = im => im.size ? ' · ' + (im.size/1024).toFixed(0) + ' KB' : '';
  const body = imgs.map(im => {
    const n = escHtml(im.name), nJs = mgEsc(im.name), u = escHtml(im.url);
    return `
    <div class="mgRow" data-name="${n}">
      <img class="mgThumb" src="${u}" data-full="${u}" loading="lazy" decoding="async" title="双击放大预览">
      <span class="mgRowName">${n}</span>
      <span class="mgRowInfo"><span class="dims">…</span>${kb(im)}</span>
      <span class="mgRowOps">
        <a href="javascript:void(0)" onclick="trashRestore('${nJs}')">还原</a>
        <a href="javascript:void(0)" class="mgDel" onclick="trashDelete('${nJs}')">永久删除</a>
      </span>
    </div>`;
  }).join('');
  $('mgMain').innerHTML = `
    <div class="mgDetailHead">
      <span class="mgName">🗑 回收站 · ${imgs.length} 张</span>
      <div class="mgBtns">
        ${imgs.length ? '<button class="danger" onclick="trashEmpty()">清空回收站</button>' : ''}
      </div>
    </div>
    <div class="mgList">${body || '<div class="empty">回收站是空的</div>'}</div>`;
  bindCard($('mgMain'));
}
async function trashRestore(name){
  const j = await post('/api/trash/restore', { name }).catch(() => ({ error: '请求失败' }));
  if (j.error) return logMsg('还原失败：' + j.error, true);
  logMsg('已还原到历史记录');
  loadHistory();
  mgRender();
}
async function trashDelete(name){
  const ok = await uiAsk({ title:'永久删除', msg:`彻底删除「${name}」？此操作不可恢复！`, okText:'永久删除', danger:true });
  if (!ok) return;
  const j = await post('/api/trash/delete', { name }).catch(() => ({ error: '请求失败' }));
  if (j.error) return logMsg('删除失败：' + j.error, true);
  _metaMap.delete(name);
  logMsg('已永久删除');
  mgRender();
}
async function trashEmpty(){
  const ok = await uiAsk({ title:'清空回收站', msg:`彻底删除回收站里的全部 ${mgTrashItems.length} 张图片？此操作不可恢复！`, okText:'全部删除', danger:true });
  if (!ok) return;
  const j = await post('/api/trash/empty', {}).catch(() => ({ error: '请求失败' }));
  if (j.error) return logMsg('清空失败：' + j.error, true);
  logMsg(`已永久清空 ${j.count} 张图片`);
  mgRender();
}

async function mgCreate(){
  const name = await uiAsk({ title:'新建合集', msg:'输入合集名称', value:'' });
  if (!name || !name.trim()) return;
  const j = await post('/api/collections/create', { name: name.trim() });
  if (j.error) return logMsg('创建失败：' + j.error, true);
  refreshHistColl(); mgRender();
  logMsg('已创建合集「' + j.name + '」');
}
async function mgRename(cid, cur){
  const name = await uiAsk({ title:'重命名合集', value:cur });
  if (!name || !name.trim() || name === cur) return;
  const j = await post('/api/collections/rename', { id: cid, name: name.trim() });
  if (j.error) return logMsg('重命名失败：' + j.error, true);
  refreshHistColl(); mgRender();
  logMsg('已重命名为「' + j.name + '」');
}
async function mgDelete(cid, name){
  const ok = await uiAsk({ title:'删除合集', msg:`删除合集「${name}」？只解除关联，不会删除 outputs/ 里的图片`, okText:'删除', danger:true });
  if (!ok) return;
  const j = await post('/api/collections/delete', { id: cid });
  if (j.error) return logMsg('删除失败：' + j.error, true);
  if (mgOpenId === cid) mgOpenId = null;
  refreshHistColl(); mgRender();
  logMsg('已删除合集「' + name + '」');
}
async function mgRemoveItem(cid, name){
  const j = await post('/api/collections/item', { id: cid, name, add: false });
  if (j.error) return logMsg('移出失败：' + j.error, true);
  mgRender();
  logMsg('已移出合集');
}

async function mgExport(cid){
  const j = await post('/api/export', { cid }).catch(() => ({error:'请求失败'}));
  if (j.error) return logMsg('导出失败：' + j.error, true);
  logMsg(`已导出 ${j.count} 张到 exports/，文件夹已打开`);
}

async function mgExportZip(cid){
  const r = await fetch('/api/collections/export?id=' + encodeURIComponent(cid));
  const ct = r.headers.get('Content-Type') || '';
  if (!ct.includes('application/zip')){
    const j = await r.json().catch(() => ({}));
    return logMsg('导出包失败：' + (j.error || '未知错误'), true);
  }
  const blob = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = cid === 'all' ? 'snoakari-collections-all.zip' : 'snoakari-collections.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function mgImportZip(){
  const inp = $('mgZipFile');
  inp.onchange = async () => {
    const f = inp.files[0];
    inp.value = '';
    if (!f) return;
    const r = await fetch('/api/collections/import', { method: 'POST', body: f });
    const j = await r.json();
    if (j.error) return logMsg('导入失败：' + j.error, true);
    uiAlert('导入完成', `新建收藏夹 ${j.created} 个、合并 ${j.merged} 个\n新增图片 ${j.added} 张、内容重复跳过 ${j.skipped} 张`);
    refreshHistColl(); mgRender();
  };
  inp.click();
}

function mgImportImages(cid){
  const inp = $('mgImgFiles');
  inp.onchange = async () => {
    const fs = [...inp.files];
    inp.value = '';
    if (!fs.length) return;
    let ok = 0;
    const fail = [];
    for (const f of fs){
      try{
        const r = await fetch('/api/collections/import_image?name=' + encodeURIComponent(f.name),
                               { method: 'POST', body: f });
        const j = await r.json();
        if (j.error){ fail.push(f.name + '：' + j.error); continue; }
        await post('/api/collections/item', { id: cid, name: j.name, add: true });
        ok++;
      }catch(e){ fail.push(f.name + '：' + e); }
    }
    if (fail.length) uiAlert('导入结果', '成功导入 ' + ok + ' 张；失败：\n' + fail.join('\n'));
    else logMsg('已导入 ' + ok + ' 张图片');
    refreshHistColl(); mgRender();
  };
  inp.click();
}

/* ---------- 通用输入/确认弹窗（替代浏览器默认 prompt/confirm/alert） ---------- */
let askResolve = null;
function uiAsk(opt){
  return new Promise(res => {
    askResolve = res;
    $('askTitle').textContent = opt.title || '请输入';
    const msg = $('askMsg');
    msg.textContent = opt.msg || '';
    msg.style.display = opt.msg ? '' : 'none';
    msg.style.whiteSpace = 'pre-wrap';
    const inp = $('askInput');
    if (opt.value === undefined || opt.value === null){ inp.style.display = 'none'; inp.value = ''; }
    else { inp.style.display = ''; inp.value = opt.value; }
    const cancelBtn = $('askCancelBtn');
    if (cancelBtn) cancelBtn.style.display = opt.onlyOk ? 'none' : '';
    const ok = $('askOkBtn');
    ok.textContent = opt.okText || '确定';
    ok.className = opt.danger ? 'danger' : 'primary';
    $('askModal').style.display = 'flex';
    if (inp.style.display !== 'none'){ setTimeout(() => { inp.focus(); inp.select(); }, 30); }
  });
}
function askCancel(){ $('askModal').style.display = 'none'; if (askResolve){ askResolve(null); askResolve = null; } }
function askOk(){
  const v = $('askInput').style.display === 'none' ? true : $('askInput').value;
  $('askModal').style.display = 'none';
  if (askResolve){ askResolve(v); askResolve = null; }
}

document.addEventListener('keydown', e => {
  if ($('maskModal').style.display === 'flex'){
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z'){ e.preventDefault(); undoMaskCanvas(); return; }
    if (e.key === 'Escape'){ closeMaskEditor(); return; }
  }
  if ($('lb').style.display === 'flex'){
    if (e.key === 'Escape'){ lbClose(); return; }
    if (e.key === 'ArrowLeft'){ e.preventDefault(); lbStep(-1); return; }
    if (e.key === 'ArrowRight'){ e.preventDefault(); lbStep(1); return; }
  }
  if (e.key !== 'Escape') return;
  if ($('askModal').style.display === 'flex') { askCancel(); return; }
  if (mgPicking) mgPickCancel();
});
