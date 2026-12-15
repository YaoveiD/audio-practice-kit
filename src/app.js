'use strict';
const $ = id => document.getElementById(id);
const icons = {
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8"/>',
  folder: '<path d="M3 17V6a2 2 0 0 1 2-2h5l2.5 3H19a2 2 0 0 1 2 2v2M5 20h13a2 2 0 0 0 2-1.5l2-6.5H7l-2 6c-.45 1.5-2 1-2-1"/>',
  loop: '<path d="M20 10V8a3 3 0 0 0-3-3H6l3-3M6 5l3 3M4 14v2a3 3 0 0 0 3 3h11l-3 3m3-3-3-3"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  play: '<path fill="currentColor" stroke="none" d="M5.5 4.1Q5.5 1.8 7.6 3L21 10.8Q23 12 21 13.2L7.6 21Q5.5 22.2 5.5 19.9Z"/>',
  pause: '<rect x="5" y="3" width="5" height="18" rx="1.35" stroke="none" fill="currentColor"/><rect x="14" y="3" width="5" height="18" rx="1.35" stroke="none" fill="currentColor"/>',
  loading: '<path d="M21 12a9 9 0 1 1-9-9"/>',
  prev: '<path fill="currentColor" stroke="none" d="M18.3 4.6q1.7-1 1.7 1V18.4q0 2-1.7 1L7.6 12.9q-1.6-.9 0-1.8Z"/><path d="M4.8 5V19" stroke-width="2.4"/>',
  next: '<path fill="currentColor" stroke="none" d="M5.7 4.6q-1.7-1-1.7 1V18.4q0 2 1.7 1l10.7-6.5q1.6-.9 0-1.8Z"/><path d="M19.2 5V19" stroke-width="2.4"/>',
  back: '<path d="M4 9a8.5 8.5 0 1 1-.3 5M4 3.5V9h5.5"/><path d="m10.8 11 1.8-1.4v6"/>',
  forward: '<path d="M20 9a8.5 8.5 0 1 0 .3 5M20 3.5V9h-5.5"/><path d="m10.8 11 1.8-1.4v6"/>',
  volume: '<path d="M3 9h4l5-4v14l-5-4H3ZM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  mute: '<path d="M3 9h4l5-4v14l-5-4H3ZM16 10l5 5m0-5-5 5"/>',
  minus: '<path d="M5 12H19"/>', plus: '<path d="M5 12H19M12 5V19"/>',
  reset: '<path d="M3.5 10A8.6 8.6 0 1 1 5 17M3.5 4v6h6"/>',
  metronome: '<path d="M4 21 9 3h6l5 18ZM12 15l8-11M7 16h10M16 7l3 2"/>',
  voice: '<rect x="8" y="2" width="8" height="13" rx="4"/><path d="M5 10v1a7 7 0 0 0 14 0v-1m-7 8v4m-3 0h6"/>',
  band: '<path d="M2 11v2m4-6v10m4-14v18m4-15v12m4-9v6m4-4v2"/>',
  rhythm: '<path d="m12 10 6-6 2-1 1 1-1 2-6 6m-2-2c-1-1-3-2-5-1s-1 3-3 4c-2 1-3 4 0 7s6 2 7 0 3-1 4-3 0-4-1-5Z"/><circle cx="10" cy="14" r="1.5"/><path d="m5.5 16 2.5 2.5"/>',
  solo: '<path d="M14 2 4 14h7l-1 8 10-13h-7Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.3"/>'
};
function icon(name) {
  return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</svg>';
}
document.querySelectorAll('[data-icon]').forEach(el => el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon)));

const names = {voice:'Vocals', band:'Band', rhythm:'Rhythm guitar', solo:'Guitar solo'};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
function stamp(s, round=false) {
  s = round ? Math.round(s) : Math.floor(s);
  return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
}
function paintRange(el) {
  const lo = +el.min || 0, hi = +el.max || 100;
  el.style.setProperty('--pct', (100*(+el.value-lo)/(hi-lo)) + '%');
}
function notice(msg, ms=2500) {
  clearTimeout(notice.timer);
  $('notice').textContent = msg;
  $('notice').hidden = false;
  notice.timer = setTimeout(() => $('notice').hidden = true, ms);
}
function emptySession() {
  return {title:'Metronome',artist:'No tracks loaded',bpm:120,duration:128,
    grid:Array.from({length:257},(_,i)=>i*.5),
    sections:[{bar:1,label:'4/4 · 64 bars'}], peaks:[], audio:{}, empty:true};
}

let song, engine, loading = false, meterOn = false, count = 0;
let A = null, B = null, looping = false, masterMuted = false;
let activeSection = -1, lastBeat = -1, lastX = -1, cursor = null;
const volumes = {};
const initial = window.PRACTICE;
const timeline = $('wave');
function setSong(next) {
  song = next;
  engine = new PracticeEngine(song);
  A = B = null;
  activeSection = lastBeat = lastX = -1;
  looping = false;
  meterOn = !!song.empty;
  const shift = Number.isInteger(song.pitch?.semitones) ? clamp(song.pitch.semitones,-12,12) : 1;
  engine.pitch = song.pitch?.initial ? shift : 0;
  masterMuted = false;
  $('songName').textContent = song.title;
  $('artist').textContent = song.artist;
  document.title = song.title + ' · Soundcheck';
  $('total').textContent = stamp(song.duration,true);
  timeline.setAttribute('aria-valuemax',song.duration);
  $('sections').replaceChildren();
  song.sections.forEach((s,i) => {
    // Start pickup phrases one beat early and keep whole-bar loop lengths.
    const pickup = s.pickup || 0;
    s.time = song.grid[(s.bar-1)*4 - pickup];
    const next = song.sections[i+1];
    s.loopEnd = next ? song.grid[(next.bar-1)*4 - pickup] : song.duration;
    const btn = document.createElement('button');
    btn.textContent = s.label;
    btn.title = 'Jump to '+s.label+' · '+stamp(s.time);
    btn.style.flexGrow = Math.max(1,(song.sections[i+1]?.bar ?? song.grid.length/4+1) - s.bar);
    btn.addEventListener('click',()=>jumpSection(i));
    $('sections').append(btn);
  });
  $('keys').children[0].textContent = song.pitch?.original || 'Original';
  $('keys').children[1].textContent = song.pitch?.target || ((shift>0?'+':'')+shift+(Math.abs(shift)===1?' semitone':' semitones'));
  $('keys').children[1].dataset.pitch = shift;
  for (const b of $('keys').children) b.disabled = !!song.empty;
  $('tempo').value = 100;
  setupTracks();
  updateSpeed();
  updatePitch();
  updateClick();
  updateMaster();
  updateLoop();
  resize();
  render();
}
function setupTracks() {
  $('tracks').replaceChildren();
  for (const [id, label] of Object.entries(names)) {
    const absent = !(id in song.audio);
    const row = document.createElement('div');
    row.className = 'track' + (absent?' absent':'');
    row.id = 'row-'+id;
    row.innerHTML = '<span class="kind">'+icon(id)+'</span><span class="label">'+label+'</span>'+
      '<input type="range" min="0" max="100" aria-label="'+label+' volume"><output></output>'+
      '<button class="icon" id="mute-'+id+'"></button>';
    const input = row.querySelector('input'), mute = row.querySelector('button');
    input.disabled = mute.disabled = absent;
    const track = volumes[id] = {row,input,mute,absent};
    input.oninput = () => { track.muted = false; updateTrack(id); };
    mute.onclick = () => {
      if (!+input.value) { input.value = 75; track.muted = false; }
      else track.muted = !track.muted;
      updateTrack(id);
    };
    $('tracks').append(row);
  }
  resetTracks();
}
function resetTracks() {
  for (const [id, track] of Object.entries(volumes)) {
    track.muted = track.absent || (id === 'rhythm' && Object.keys(song.audio).length>1);
    track.input.value = track.absent ? 0 : (track.muted ? 65 : 100);
    updateTrack(id);
  }
}
function updateTrack(id) {
  const {row,input,mute,absent,muted} = volumes[id];
  const off = muted || !+input.value;
  const level = off ? 0 : +input.value;
  paintRange(input);
  row.classList.toggle('muted',off);
  mute.innerHTML = icon(off ? 'mute' : 'volume');
  mute.title = absent ? names[id]+' not loaded' : (off?'Unmute ':'Mute ')+names[id].toLowerCase();
  mute.setAttribute('aria-label',mute.title);
  mute.setAttribute('aria-pressed',String(off));
  row.querySelector('output').textContent = absent?'—':(off?'Muted':level+'%');
  engine.volume(id,level/100);
  const rhythm = volumes.rhythm;
  $('note').textContent = song.empty?'Import tracks to play along. Your files stay on this device.':
    !song.audio.rhythm?'Audio stays on this device.':
    rhythm?.muted || !+rhythm?.input.value ? 'Rhythm guitar is muted. Move its slider to hear the part.':
    'Rhythm guitar is on. Mute it to play the part yourself.';
}
function updateMaster() {
  paintRange($('master'));
  const volume = masterMuted ? 0 : +$('master').value;
  $('masterMute').innerHTML = icon(volume ? 'volume':'mute');
  $('masterMute').setAttribute('aria-pressed',String(!volume));
  engine.volume('master',volume/100);
}
$('master').oninput = () => {masterMuted = false; updateMaster();};
$('masterMute').onclick = () => {
  if (!+$('master').value) { $('master').value = 85; masterMuted = false; }
  else masterMuted = !masterMuted;
  updateMaster();
};
$('reset').onclick = resetTracks;
function updateSpeed() {
  const n = +$('tempo').value;
  $('speed').textContent = n+'%';
  $('bpm').textContent = (song.bpm*n/100).toFixed(1)+' BPM';
  paintRange($('tempo'));
  for (const b of $('presets').children) b.setAttribute('aria-pressed',String(+b.value===n));
  engine.rate = n/100;
  engine.sync();
}
function adjustSpeed(diff) {
  $('tempo').value = clamp(+$('tempo').value+diff,25,150);
  updateSpeed();
}
$('minus').onclick = () => adjustSpeed(-5);
$('plus').onclick = () => adjustSpeed(5);
$('tempo').oninput = updateSpeed;
for(const speed of [50,65,75,85,100,125]) {
  const b = document.createElement('button');
  b.textContent = speed+'%';
  b.value = speed;
  b.onclick = () => { $('tempo').value = speed; updateSpeed(); };
  $('presets').append(b);
}
function updatePitch() {
  for (const b of $('keys').children) b.setAttribute('aria-pressed',String(+b.dataset.pitch===engine.pitch));
  engine.sync();
}
for(const b of $('keys').children) b.onclick = () => {engine.pitch = +b.dataset.pitch; updatePitch();};
function updateClick() {
  paintRange($('clickVolume'));
  $('clickVal').textContent = $('clickVolume').value+'%';
  $('metronome').setAttribute('aria-checked',String(meterOn));
  engine.metronome(meterOn, +$('clickVolume').value/100);
}
$('clickVolume').oninput = updateClick;
$('metronome').onclick = () => {meterOn = !meterOn; updateClick();};
for (const b of $('count').children) b.onclick = () => {
  count = +b.dataset.count;
  for (const el of $('count').children) el.setAttribute('aria-pressed',String(el===b));
};
function sectionAt(t) {
  let index = song.sections.length-1;
  while (index && song.sections[index].time > t+.00001) index--;
  return index;
}
function updateLoop() {
  $('a').classList.toggle('set',A!==null);
  $('b').classList.toggle('set',B!==null);
  $('loop').setAttribute('aria-pressed',String(looping));
  $('clear').hidden = A===null && B===null;
  $('selection').hidden = A===null && B===null;
  $('selection').style.left = 100*(A??0)/song.duration+'%';
  $('selection').style.right = 100*(1-(B??song.duration)/song.duration)+'%';
  $('selection').style.opacity = looping?1:.5;
  engine.start = looping ? A : 0;
  engine.end = looping ? B : 0;
  $('loopText').textContent = $('clear').hidden ? '' : 'A '+(A===null?'—':stamp(A))+'   ·   B '+(B===null?'—':stamp(B));
}
function clearLoop() {
  looping = false; A = B = null; updateLoop(); engine.sync();
}
function activateLoop() {
  looping = true; updateLoop();
  if (engine.position < A || engine.position >= B) engine.seek(A);
  else engine.sync();
  render();
}
function toggleLoop() {
  if (looping) {
    looping=false; updateLoop(); engine.sync(); return;
  }
  const i = sectionAt(engine.position);
  if (A===null && B===null) {
    A = song.sections[i].time;
    B = song.sections[i].loopEnd;
  } else if (B===null) B = song.sections[sectionAt(A)+1]?.time ?? song.duration;
  else if (A===null) A = song.sections[sectionAt(Math.max(B-.001,0))].time;
  activateLoop();
}
function setMarker(which) {
  const t = engine.position, g = song.grid;
  const idx = beatIndex(g,t+.0001);
  if(which==='a') {
    A = g[Math.min(idx,g.length-2)];
    if(B!==null && A>=B) B = null;
  } else {
    const v = g[idx] > 0 && t-g[idx]<.035 ? g[idx] : g[Math.min(idx+1,g.length-1)];
    if(A!==null && v<=A) {notice('Set B after A to create a loop.'); return;}
    B = Math.min(v,song.duration);
    if (A===null) A = 0;
  }
  if (A!==null && B!==null) activateLoop();
  else { looping = false; updateLoop(); engine.sync(); }
}
$('a').onclick = () => setMarker('a');
$('b').onclick = () => setMarker('b');
$('loop').onclick = toggleLoop;
$('clear').onclick = clearLoop;
function go(t) {
  t = clamp(t,0,song.duration);
  if (looping && (t<A || t>=B)) {looping=false; updateLoop();}
  engine.seek(t);
  render();
}
function jumpSection(i) {
  i = clamp(i,0,song.sections.length-1);
  if (looping) {
    A = song.sections[i].time; B = song.sections[i].loopEnd;
    updateLoop();
  }
  go(song.sections[i].time);
}
function moveBar(dir) {
  const g = song.grid;
  const bar = Math.floor(beatIndex(g,engine.position+.0001)/4);
  go(g[clamp((bar+dir)*4,0,g.length-1)]);
}
$('prev').onclick = () => jumpSection(sectionAt(engine.position)-1);
$('next').onclick = () => jumpSection(sectionAt(engine.position)+1);
$('back').onclick = () => moveBar(-1);
$('nextBar').onclick = () => moveBar(1);
function playIcon() {
  $('play').innerHTML = icon(loading?'loading':engine.playing?'pause':'play');
  $('play').setAttribute('aria-busy',String(loading));
  $('play').setAttribute('aria-label',loading?'Loading':engine.playing?'Pause':'Play');
}
async function play() {
  if (loading) return;
  if (engine.playing) {
    engine.pause(); playIcon(); render(); return;
  }
  loading = true; playIcon(); $('open').disabled = true;
  try {
    await engine.init((i,n) => notice('Loading track '+(i+1)+' of '+n,8000));
    updateMaster(); updateClick();
    for(const id of Object.keys(names)) updateTrack(id);
    $('notice').hidden = true;
    engine.schedule(engine.position,count);
  } catch(err) {
    console.error(err);
    await engine.dispose();
    notice('Playback failed. '+err.message,7500);
  } finally {
    loading = false; $('open').disabled = false; playIcon(); render();
  }
}
$('play').onclick = play;

let bars = [];
function resize() {
  const c = $('waveform'), w = c.clientWidth, h = c.clientHeight;
  if (!w || !h) return;
  const d = window.devicePixelRatio||1;
  c.width = Math.round(w*d); c.height = Math.round(h*d);
  c.getContext('2d').scale(d,d);
  const count = Math.max(1,Math.floor(w / (w>600?4:3)));
  const peaks = song.peaks;
  bars = Array.from({length:count},(_,i)=>{
    const start = Math.floor(i*peaks.length/count);
    const end = Math.max(start+1,Math.floor((i+1)*peaks.length/count));
    // Preserve the local dynamic range even in a condensed, full-song view.
    const value = peaks.length ? Math.pow(peaks[Math.min(peaks.length-1,Math.floor((start+end)/2))]/255,1.4)
                               : (i%4===0 ? .48 : .16);
    return Math.max(3, Math.floor(value*(h-13)));
  });
  lastX = -1; draw(engine.position);
}
function draw(t) {
  const c = $('waveform'), w = c.clientWidth, h = c.clientHeight;
  const pixel = Math.round(t/song.duration*w);
  if (lastX === pixel) return;
  lastX = pixel;
  $('playhead').style.left = (t/song.duration*100)+'%';
  const ctx = c.getContext('2d'), step = w/bars.length;
  ctx.clearRect(0,0,w,h);
  bars.forEach((size,i) => {
    ctx.fillStyle = i*step<pixel ? '#e84b28' : '#94958f';
    const width = step > 3.6?2.6:1.9;
    ctx.beginPath(); ctx.roundRect(i*step+.5,(h-size)/2,width,size,1.1); ctx.fill();
  });
}
function render() {
  if (engine.playing && !looping && engine.position >= song.duration) {
    engine.pause(); engine.seek(0); playIcon();
  }
  const t = cursor ?? engine.position, remaining = engine.remaining;
  const section = sectionAt(t);
  const i = Math.min(beatIndex(song.grid,t),song.grid.length-2);
  $('position').textContent = stamp(t);
  timeline.setAttribute('aria-valuenow',t.toFixed(2));
  timeline.setAttribute('aria-valuetext',stamp(t));
  if (section!==activeSection) {
    activeSection = section;
    const buttons = $('sections').children;
    for (let j=0;j<buttons.length;j++) buttons[j].setAttribute('aria-current',String(section===j));
    const el = buttons[section];
    if (el.offsetLeft < $('sections').scrollLeft || el.offsetLeft+el.offsetWidth > $('sections').scrollLeft+$('sections').clientWidth)
      $('sections').scrollLeft = el.offsetLeft - 12;
  }
  $('sectionName').textContent = remaining?'Count-in '+remaining:song.sections[section].label;
  $('bar').textContent = 'Bar '+(1+Math.floor(i/4));
  const beat = remaining ? (i+8-remaining)%4 : i%4;
  const state = beat+(engine.playing?4:0);
  if(lastBeat!==state) {
    lastBeat = state;
    Array.from($('beats').children).forEach((b,j)=>{b.className=j===beat?(engine.playing?'active':'idle'):'';});
  }
  draw(t);
}
function frame() {
  if (engine.playing) render();
  requestAnimationFrame(frame);
}
function locate(e) {
  const rect = timeline.getBoundingClientRect();
  const fraction = clamp((e.clientX-rect.left)/rect.width,0,1);
  const t = fraction*song.duration;
  $('hover').hidden = false;
  $('hover').style.left = clamp(fraction*rect.width,24,rect.width-24)+'px';
  $('hover').textContent = stamp(t);
  return t;
}
timeline.onpointerdown = e => { timeline.setPointerCapture(e.pointerId);cursor=locate(e);render(); };
timeline.onpointermove = e => {const t=locate(e);if(cursor!==null){cursor=t;render();}};
timeline.onpointerup = e => {if(cursor!==null){cursor=null;go(locate(e));$('hover').hidden=true;}};
timeline.onpointercancel = () => {cursor=null;$('hover').hidden=true;render();};
timeline.onpointerleave = () => {$('hover').hidden=true;};

function show(title,html) {
  $('dialogTitle').textContent = title;
  $('detail').innerHTML = html;
  $('dialog').showModal();
}
$('close').onclick = () => $('dialog').close();
$('dialog').onclick = e => {
  if (e.target !== $('dialog')) return;
  const r = $('dialog').getBoundingClientRect();
  if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) $('dialog').close();
};
$('help').onclick = () => {
  const list = [
    ['Play or pause','Space'],['Move one bar','←','→'],['Change section','Shift','← / →'],
    ['Change speed by 5%','−','+'],['Set loop start or end','A','B'],
    ['Toggle loop','L'],['Clear loop markers','Esc'],['Toggle metronome','M'],['Toggle rhythm guitar','G']
  ];
  show('Keyboard shortcuts','<dl>'+list.map(([name,...keys])=>'<div><dt>'+name+'</dt><dd>'+
    keys.map(k=>'<kbd>'+k+'</kbd>').join(' ')+'</dd></div>').join('')+
    '</dl><p>Click the waveform to seek or choose a section. A snaps back to the beat and B snaps forward. With no markers set, Loop repeats the current section.</p>');
};
$('about').onclick = () => {
  if (song.custom || song.empty) {
    show('Track info','<p>Import separate tracks to mix them independently. All tracks start together. With a single mix, you can adjust speed and pitch or loop a passage.</p><p>The metronome plays in 4/4. Changing speed preserves pitch. With a count-in enabled, playback starts at the beginning of the current beat.</p>');
    return;
  }
  show('Track info','');
  const notes = Array.isArray(song.notes) ? song.notes : [];
  for (const item of notes) {
    if (typeof item !== 'string') continue;
    const p = document.createElement('p');
    p.textContent = item;
    $('detail').append(p);
  }
  if (Array.isArray(song.sources)) {
    const links = document.createElement('p');
    for (const source of song.sources) {
      if (!Array.isArray(source) || typeof source[1] !== 'string' || !source[1].startsWith('https://')) continue;
      const a = document.createElement('a');
      a.textContent = typeof source[0] === 'string' ? source[0] : source[1];
      a.href = source[1];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      links.append(a);
    }
    $('detail').append(links);
  }
  const credit = document.createElement('p');
  credit.textContent = 'Audio stays on this device. Signalsmith Stretch handles speed and pitch changes.';
  $('detail').append(credit);
};

function checkPackage(obj) {
  if (!obj || typeof obj.title!=='string' || typeof obj.artist!=='string' ||
      !Number.isFinite(obj.duration) || obj.duration<=0 || obj.duration>3600 ||
      !Number.isFinite(obj.bpm) || obj.bpm<20 || obj.bpm>360 ||
      !Array.isArray(obj.grid) || obj.grid.length<2 || obj.grid.length>30000 ||
      obj.grid[0]!==0 || obj.grid.some((v,i,a)=>!Number.isFinite(v)||(i&&v<=a[i-1])) ||
      Math.abs(obj.grid.at(-1)-obj.duration)>.01 ||
      !Array.isArray(obj.sections) || obj.sections[0]?.bar!==1 || obj.sections.length>200 ||
      obj.sections.some((v,i,a)=>typeof v?.label!=='string'||!Number.isSafeInteger(v.bar)||
        (v.bar-1)*4>=obj.grid.length-1||(i>0 && v.bar<=a[i-1].bar)||
        ![undefined,0,1].includes(v.pickup)||(!i && v.pickup)) ||
      !Array.isArray(obj.peaks) || obj.peaks.length>12000 ||
      obj.peaks.some(v=>!Number.isFinite(v)||v<0||v>255) ||
      !obj.audio || !Object.keys(obj.audio).length ||
      Object.entries(obj.audio).some(([k,v])=>!Object.hasOwn(names,k)||typeof v!=='string'||!v.length))
    throw Error('Choose a valid .practice file.');
  return obj;
}
async function manualSession() {
  const bpm = Number($('importBpm').value);
  if (!Number.isFinite(bpm) || bpm<30 || bpm>300) throw Error('Enter a tempo between 30 and 300 BPM.');
  const files = Object.keys(names).map(id=>[id,$('file-'+id).files[0]]).filter(x=>x[1]);
  if(!files.length) throw Error('Choose a practice file or at least one audio track.');
  const audio = Object.fromEntries(files);
  const ctx = new OfflineAudioContext(1, 1, 22050);
  let duration = 0;
  const vectors = [];
  for(const [,file] of files) {
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
    duration = Math.max(duration,buffer.duration);
    if (duration>3600) throw Error('Choose tracks up to one hour long.');
    const samples = buffer.getChannelData(0), vector = [];
    const stride = Math.max(1,Math.ceil(samples.length/1200));
    for(let i=0;i<samples.length;i+=stride) {
      let m=0;
      for(let j=i;j<Math.min(samples.length,i+stride);j+=5) m=Math.max(m,Math.abs(samples[j]));
      vector.push(m);
    }
    vectors.push({duration:buffer.duration,vector});
  }
  const peaks = Array.from({length:1200},(_,i)=>Math.max(...vectors.map(v=>
    v.vector[Math.floor(i*v.vector.length/1200*duration/v.duration)]||0)));
  const max = Math.max(.001,...peaks);
  const grid=[];
  for(let i=0;i*60/bpm<duration-.001;i++) grid.push(i*60/bpm);
  grid.push(duration);
  return {title:files[0][1].name.replace(/\.[^.]+$/,''),artist:files.length+(files.length===1?' local track':' local tracks'),custom:true,
    bpm, duration, audio, grid, peaks:peaks.map(v=>Math.round(v*255/max)), sections:[{bar:1,label:'Full song'}]};
}
function fileField(id, label, accept) {
  return '<label class="formRow fileRow"><span>'+label+'</span>'+
    '<span class="filePick"><span class="fileName">Choose file</span>'+
    '<input type="file" id="'+id+'" aria-label="Choose '+label.toLowerCase()+'" accept="'+accept+'"></span></label>';
}
$('open').onclick = () => {
  if (loading) return;
  show('Import tracks','<p>Open a .practice file with saved tracks, beats and sections. Your files stay on this device.</p>'+
    fileField('sessionFile','Practice file','.practice,application/json')+
    '<p>Or choose audio tracks that start on the same downbeat. For a single backing track, use Band.</p>'+
    Object.entries(names).map(([id,label])=>fileField('file-'+id,label,'audio/*')).join('')+
    '<label class="formRow"><span>Original BPM</span><input type="number" step=".1" min="30" max="300" value="120" id="importBpm"></label>'+
    '<p id="error" role="alert"></p><button id="import" class="action">Load session</button>');
  for (const input of $('detail').querySelectorAll('input[type=file]')) {
    input.onchange = () => {
      const fileName = input.files[0]?.name;
      input.previousElementSibling.textContent = fileName || 'Choose file';
      input.title = fileName || input.getAttribute('aria-label');
    };
  }
  $('import').onclick = async () => {
    const action = $('import');
    action.disabled = true; action.textContent = 'Loading…';
    try {
      const file=$('sessionFile').files[0];
      const next=file ? checkPackage(JSON.parse(await file.text())) : await manualSession();
      if (!$('dialog').open || !action.isConnected) return;
      await engine.dispose();
      setSong(next); playIcon(); $('dialog').close();
    } catch(e) {
      if (action.isConnected) $('error').textContent = 'Import failed. '+e.message;
    } finally {action.disabled=false;action.textContent='Load session';}
  };
};
document.addEventListener('keydown',e=>{
  if(e.metaKey||e.altKey||e.ctrlKey||$('dialog').open||e.isComposing) return;
  if(e.target.matches('input[type=range]') && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
  const k = e.key.toLowerCase();
  if(![' ','arrowleft','arrowright','a','b','l','escape','m','g','+','=','-','?'].includes(k)) return;
  e.preventDefault();
  if(e.repeat&&!['arrowleft','arrowright','+','=','-'].includes(k)) return;
  switch(k){
    case ' ': play();break;
    case 'arrowleft':case 'arrowright': {
      const d=k==='arrowleft'?-1:1;
      if(e.shiftKey) jumpSection(sectionAt(engine.position)+d); else moveBar(d);
      break;
    }
    case 'a':case 'b':setMarker(k);break;
    case 'l':toggleLoop();break;
    case 'escape':clearLoop();break;
    case 'm':$('metronome').click();break;
    case 'g':$('mute-rhythm').click();break;
    case '+':case '=':adjustSpeed(5);break;
    case '-':adjustSpeed(-5);break;
    case '?':$('help').click();break;
  }
});
setSong(initial || emptySession());
new ResizeObserver(resize).observe(timeline);
playIcon();
frame();
