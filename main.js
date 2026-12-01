/* =========================================================
   Carousel Lamp · 梦幻八音盒  /  交互主程序
   - MediaPipe 手部关键点 → 旋转无关的手势判定
   - 稳定门限 + 单手势冷却，避免误触和连发
   - 轨迹追踪：左右挥动切图 / 招手换色
   ========================================================= */
'use strict';

/* ---------------- 0. 配置与节点 ---------------- */
const PHOTO_LIBRARY = [
    './photos/1.webp', './photos/2.webp',
    './photos/3.webp', './photos/4.webp',
    './photos/5.webp', './photos/6.webp',
    './photos/7.webp', './photos/8.webp'
];

const THEMES = [
    { id: 'rose',   name: '玫瑰金' },
    { id: 'aurora', name: '极光蓝' },
    { id: 'amber',  name: '琥珀夜' }
];

const GESTURE_META = {
    none:    { icon: '✧',  name: '等待感应',   desc: '把手放进镜头试试',       guide: '' },
    open:    { icon: '🖐', name: '张开手掌',   desc: '已点亮 · 左右移动可转动', guide: 'open' },
    scissors:{ icon: '✌️', name: '剪刀手',     desc: '咔嚓！挂上一张相片',     guide: 'scissors' },
    ok:      { icon: '👌', name: 'OK 手势',    desc: '正在翻看回忆相册',       guide: 'ok' },
    thumbUp: { icon: '👍', name: '点赞',       desc: '喜欢就撒一把爱心',       guide: 'thumbUp' },
    point:   { icon: '☝️', name: '指尖聚光',   desc: '跟着食指一起发光',       guide: 'point' },
    fist:    { icon: '✊', name: '握拳',       desc: '暂停 / 继续旋转',         guide: 'fist' },
    wind:    { icon: '👐', name: '双手张开',   desc: '起风啦！',               guide: 'wind' },
    twoFist: { icon: '🤛', name: '双手握拳',   desc: '熄灯，静静待一会儿',     guide: 'twoFist' },
    swipe:   { icon: '↔️', name: '左右挥动',   desc: '转动八音盒 / 切换照片',   guide: 'swipe' },
    wave:    { icon: '🌈', name: '招手',       desc: '换一种氛围色',           guide: 'wave' },
    close:   { icon: '✊', name: '握拳退出',   desc: '合上相册',               guide: 'fist' }
};

const $ = (id) => document.getElementById(id);
const els = {
    introOverlay: $('introOverlay'), introBtn: $('introBtn'),
    bgm: $('bgm'), particleCanvas: $('particleCanvas'), fingerLight: $('fingerLight'),
    cameraStatus: $('cameraStatus'), cameraStatusText: $('cameraStatusText'),
    btnSound: $('btnSound'), btnHelp: $('btnHelp'), themeSwitch: $('themeSwitch'),
    hudIcon: $('hudIcon'), hudName: $('hudName'), hudDesc: $('hudDesc'),
    confidenceFill: $('confidenceFill'), confidenceText: $('confidenceText'),
    handCount: $('handCount'), likeCount: $('likeCount'),
    carousel: $('carousel'), photoRing: $('photoRing'), photoRingInner: $('photoRingInner'),
    flashOverlay: $('flashOverlay'), toastStack: $('toastStack'),
    photoOverlay: $('photoOverlay'), bigPhotoImg: $('bigPhotoImg'),
    photoCounter: $('photoCounter'), photoNote: $('photoNote'),
    helpOverlay: $('helpOverlay'),
    cameraPreview: $('cameraPreview'), camBody: $('camBody'), camToggle: $('camToggle'),
    camFoot: $('camFoot'), handCanvas: $('handCanvas')
};

const state = {
    started: false, soundOn: true, lightOff: false, paused: false,
    viewing: false, photoIndex: 0, likes: 0, theme: 0,
    manualRotate: 0, photoZooming: false, lastWind: 0,
    viewerTimer: null, windTimer: null, hudKey: null,
    lastPalmX: null
};

/* ---------------- 1. 声音（WebAudio 合成，无需额外素材） ---------------- */
let audioCtx = null;
let bgmFadeTimer = null;

function ensureAudio() {
    if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}

function tone(freq, dur = 0.18, type = 'sine', vol = 0.05, delay = 0) {
    if (!state.soundOn || !audioCtx) return;
    try {
        const t = audioCtx.currentTime + delay;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(vol, t + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(t);
        osc.stop(t + dur + 0.03);
    } catch (e) { /* 声音失败不影响交互 */ }
}

function sfx(kind) {
    switch (kind) {
        case 'click':   tone(660, 0.09, 'sine', 0.03); break;
        case 'sparkle': [880, 1174, 1568].forEach((f, i) => tone(f, 0.22, 'sine', 0.04, i * 0.06)); break;
        case 'wind':    tone(180, 0.6, 'triangle', 0.045); tone(240, 0.5, 'sine', 0.028, 0.1); break;
        case 'like':    [523, 659, 784].forEach((f, i) => tone(f, 0.25, 'triangle', 0.045, i * 0.05)); break;
        case 'open':    [392, 523, 659].forEach((f, i) => tone(f, 0.32, 'sine', 0.04, i * 0.07)); break;
        case 'switch':  tone(740, 0.12, 'sine', 0.03); tone(990, 0.16, 'sine', 0.028, 0.08); break;
        case 'off':     tone(220, 0.35, 'sine', 0.035); break;
    }
}

function fadeBgm(target) {
    if (bgmFadeTimer) clearInterval(bgmFadeTimer);
    const step = () => {
        const cur = els.bgm.volume;
        if (Math.abs(cur - target) < 0.03) { els.bgm.volume = target; clearInterval(bgmFadeTimer); return; }
        els.bgm.volume = cur + (target - cur) * 0.18;
    };
    bgmFadeTimer = setInterval(step, 70);
}

/* ---------------- 2. 入场 ---------------- */
function startExperience() {
    if (state.started) return;
    state.started = true;
    els.introOverlay.classList.add('hidden');
    ensureAudio();
    try {
        els.bgm.volume = 0;
        const p = els.bgm.play();
        if (p && typeof p.then === 'function') p.then(() => fadeBgm(state.soundOn ? 0.55 : 0)).catch(() => {});
    } catch (e) { /* 自动播放可能被浏览器拦截 */ }
    setRingPlaying(!state.paused);
    showToast('八音盒已唤醒 ✦');
    sfx('open');
}

/* ---------------- 3. 粒子系统 ---------------- */
const canvas = els.particleCanvas;
const ctx = canvas.getContext('2d');
let W = window.innerWidth;
let H = window.innerHeight;
let particles = [];

function resizeCanvas() {
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = W;
    canvas.height = H;
}
window.addEventListener('resize', resizeCanvas);
resizeCanvas();

function starPath(x, y, r) {
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 4) * i - Math.PI / 2;
        const rr = i % 2 ? r * 0.35 : r;
        const px = x + Math.cos(a) * rr;
        const py = y + Math.sin(a) * rr;
        if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.closePath();
}

class Particle {
    constructor(kind = 'firefly', x, y) {
        this.kind = kind;
        this.init(x, y);
    }
    init(x, y) {
        const palette = ['255, 215, 0', '255, 107, 129', '255, 255, 255'];
        this.color = this.kind === 'heart' ? '255, 107, 129' : palette[Math.floor(Math.random() * palette.length)];
        this.phase = Math.random() * Math.PI * 2;
        this.pulse = Math.random() * 0.03 + 0.01;
        this.count = 0;

        if (this.kind === 'firefly') {
            this.x = x !== undefined ? x : Math.random() * W;
            this.y = y !== undefined ? y : H + 12;
            this.size = Math.random() * 2.2 + 0.7;
            this.vy = -Math.random() * 0.8 - 0.25;
            this.vx = (Math.random() - 0.5) * 0.5;
            this.opacity = Math.random() * 0.55 + 0.25;
        } else if (this.kind === 'wind') {
            this.x = x !== undefined ? x : Math.random() * W;
            this.y = y !== undefined ? y : -20;
            this.size = Math.random() * 2.6 + 1.2;
            this.vy = Math.random() * 9 + 5;
            this.vx = (Math.random() - 0.5) * 5;
            this.opacity = 1;
            this.color = Math.random() > 0.3 ? '255, 255, 255' : '255, 230, 150';
        } else if (this.kind === 'heart') {
            this.x = x !== undefined ? x : W / 2;
            this.y = y !== undefined ? y : H / 2;
            this.size = Math.random() * 7 + 6;
            this.vy = -Math.random() * 1.6 - 0.8;
            this.vx = (Math.random() - 0.5) * 1.4;
            this.opacity = 0.95;
            this.life = 1;
        } else { // sparkle
            this.x = x !== undefined ? x : W / 2;
            this.y = y !== undefined ? y : H / 2;
            this.size = Math.random() * 2.2 + 1;
            this.vy = -Math.random() * 0.6 - 0.2;
            this.vx = (Math.random() - 0.5) * 1.6;
            this.opacity = 1;
            this.maxLife = 46 + Math.random() * 38;
        }
    }
    update() {
        this.phase += this.pulse;
        if (this.kind === 'sparkle') {
            this.x += this.vx;
            this.y += this.vy;
            this.count++;
            this.opacity = 1 - this.count / this.maxLife;
            return this.opacity > 0;
        }
        this.y += this.vy;
        this.x += this.vx + Math.sin(this.phase) * (this.kind === 'firefly' ? 0.25 : 0.08);
        if (this.kind === 'heart') {
            this.life -= 0.006;
            this.opacity = Math.max(0, this.life);
            return this.life > 0;
        }
        if (this.kind === 'wind') return this.y < H + 25;
        if (this.y < -12 || this.x < -12 || this.x > W + 12) this.init(false);
        return true;
    }
    draw() {
        const op = Math.max(0, Math.min(1, this.opacity + (this.kind === 'firefly' ? Math.sin(this.phase) * 0.18 : 0)));
        if (op <= 0) return;
        ctx.save();
        ctx.globalAlpha = op;
        ctx.fillStyle = `rgba(${this.color}, 1)`;
        ctx.shadowBlur = this.size * 4;
        ctx.shadowColor = `rgba(${this.color}, 0.9)`;
        if (this.kind === 'heart') {
            ctx.translate(this.x, this.y);
            ctx.scale(this.size / 10, this.size / 10);
            ctx.beginPath();
            ctx.moveTo(0, 6);
            ctx.bezierCurveTo(-13, -4, -8, -15, 0, -8);
            ctx.bezierCurveTo(8, -15, 13, -4, 0, 6);
            ctx.closePath();
            ctx.fill();
        } else if (this.kind === 'firefly') {
            ctx.beginPath();
            ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
            ctx.fill();
        } else {
            starPath(this.x, this.y, this.size);
            ctx.fill();
        }
        ctx.restore();
    }
}

for (let i = 0; i < 95; i++) particles.push(new Particle('firefly'));

function animateParticles() {
    ctx.clearRect(0, 0, W, H);
    particles = particles.filter((p) => p.update());
    if (particles.length > 650) particles.splice(0, particles.length - 650);
    particles.forEach((p) => p.draw());
    requestAnimationFrame(animateParticles);
}
animateParticles();

function spawnBurst(kind, x, y, count) {
    for (let i = 0; i < count; i++) {
        particles.push(new Particle(kind, x + (Math.random() - 0.5) * 110, y + (Math.random() - 0.5) * 70));
    }
}

/* ---------------- 4. 八音盒与照片环 ---------------- */
function buildPhotos() {
    const radius = 240;
    const count = PHOTO_LIBRARY.length;
    PHOTO_LIBRARY.forEach((src, i) => {
        const angle = (360 / count) * i;
        const wrapper = document.createElement('div');
        wrapper.className = 'photo-wrapper';
        wrapper.style.transform = `rotateY(${angle}deg) translateZ(${radius}px)`;
        wrapper.innerHTML = `<div class="hanging-wire"></div><div class="photo" id="photo-${i}"><img src="${src}" alt="memory"></div>`;
        els.photoRingInner.appendChild(wrapper);
    });
}
buildPhotos();

function setRingPlaying(playing) {
    els.photoRing.style.animationPlayState = playing ? 'running' : 'paused';
}
function setRingSpeed(seconds) {
    els.photoRing.style.animationDuration = seconds + 's';
}
function rotateRing(deltaDeg) {
    state.manualRotate += deltaDeg;
    els.photoRingInner.style.transform = `rotateY(${state.manualRotate}deg)`;
}
function setTool(id, on) {
    const el = $(id);
    if (el) el.classList.toggle('active', !!on);
}

function showToast(text, icon = '✦') {
    const el = document.createElement('div');
    el.className = 'toast';
    const b = document.createElement('b');
    b.textContent = icon;
    const s = document.createElement('span');
    s.textContent = text;
    el.append(b, s);
    els.toastStack.appendChild(el);
    setTimeout(() => el.remove(), 2600);
}

/* ---------------- 5. 各类交互效果 ---------------- */
function triggerTakePhoto() {
    if (state.photoZooming) return;
    state.photoZooming = true;
    setTool('btnAdd', true);

    els.flashOverlay.classList.add('active');
    setTimeout(() => els.flashOverlay.classList.remove('active'), 130);

    const idx = Math.floor(Math.random() * PHOTO_LIBRARY.length);
    const photo = $('photo-' + idx);
    if (photo) {
        photo.style.transform = 'scale(1.65) translateZ(110px)';
        photo.style.zIndex = '99';
        photo.style.boxShadow = '0 0 60px #fff, 0 0 120px rgba(255,107,129,0.9)';
    }
    spawnBurst('sparkle', W / 2, H * 0.42, 26);
    sfx('sparkle');
    showToast('留住这一刻的回忆', '✌️');

    setTimeout(() => {
        if (photo) {
            photo.style.transform = '';
            photo.style.zIndex = '';
            photo.style.boxShadow = '';
        }
        state.photoZooming = false;
        setTool('btnAdd', false);
    }, 2600);
}

function triggerWind() {
    const now = Date.now();
    if (now - state.lastWind < 1300) return;
    state.lastWind = now;
    setTool('btnWind', true);
    els.photoRing.classList.add('windy');
    setRingSpeed(9);

    const previousVolume = els.bgm.volume;
    els.bgm.volume = previousVolume * 0.6;

    for (let i = 0; i < 150; i++) {
        setTimeout(() => {
            const p = new Particle('wind');
            p.y = -30 - Math.random() * 260;
            p.x = Math.random() * W;
            particles.push(p);
        }, Math.random() * 1800);
    }
    sfx('wind');
    showToast('起风了，回忆在摇晃', '🍃');

    clearTimeout(state.windTimer);
    state.windTimer = setTimeout(() => {
        els.photoRing.classList.remove('windy');
        setRingSpeed(34);
        setTool('btnWind', false);
        els.bgm.volume = previousVolume;
    }, 3300);
}

function setLight(off) {
    if (state.lightOff === off) return;
    state.lightOff = off;
    document.body.classList.toggle('lights-off', off);
    setTool('btnLight', off);
    fadeBgm(state.soundOn ? (off ? 0.24 : 0.55) : 0);
    sfx(off ? 'off' : 'switch');
    showToast(off ? '灯灭了，静静待一会儿' : '灯亮了，故事继续', off ? '🌙' : '💡');
}

function togglePause(force) {
    state.paused = force === undefined ? !state.paused : !!force;
    setRingPlaying(!state.paused);
    setTool('btnPause', state.paused);
    sfx('click');
    showToast(state.paused ? '旋转已暂停' : '旋转继续', '✊');
}

function triggerLike(x, y) {
    state.likes++;
    els.likeCount.textContent = '♡ ' + state.likes;
    const px = typeof x === 'number' ? x : W / 2;
    const py = typeof y === 'number' ? y : H * 0.62;
    spawnBurst('heart', px, py, 24);
    spawnBurst('sparkle', px, py, 12);
    sfx('like');
    showToast('已收藏第 ' + state.likes + ' 份心动', '♡');
}

let fingerLightTimer = null;
function updateFingerLight(x, y) {
    els.fingerLight.style.left = x + 'px';
    els.fingerLight.style.top = y + 'px';
    els.fingerLight.classList.add('show');
    clearTimeout(fingerLightTimer);
    fingerLightTimer = setTimeout(() => els.fingerLight.classList.remove('show'), 480);
}
function demoPoint() {
    updateFingerLight(W / 2, H * 0.44);
    spawnBurst('sparkle', W / 2, H * 0.44, 22);
    sfx('sparkle');
    showToast('指尖聚光已点亮', '☝️');
}

function cycleTheme(index) {
    state.theme = index === undefined ? (state.theme + 1) % THEMES.length : index % THEMES.length;
    document.body.dataset.theme = THEMES[state.theme].id;
    els.themeSwitch.querySelectorAll('.theme-dot').forEach((dot, i) => dot.classList.toggle('active', i === state.theme));
    sfx('switch');
    showToast('切换氛围 · ' + THEMES[state.theme].name, '🌈');
}

/* ---------------- 6. 相册浏览 ---------------- */
function renderBigPhoto() {
    els.bigPhotoImg.style.opacity = '0';
    setTimeout(() => {
        els.bigPhotoImg.src = PHOTO_LIBRARY[state.photoIndex];
        els.bigPhotoImg.style.opacity = '1';
    }, 170);
    const n = String(state.photoIndex + 1).padStart(2, '0');
    els.photoCounter.textContent = n + ' / ' + String(PHOTO_LIBRARY.length).padStart(2, '0');
    els.photoNote.textContent = 'MEMORY ' + n;
}

function openViewer(index) {
    state.viewing = true;
    state.photoIndex = Number.isInteger(index)
        ? (index + PHOTO_LIBRARY.length) % PHOTO_LIBRARY.length
        : Math.floor(Math.random() * PHOTO_LIBRARY.length);
    renderBigPhoto();
    els.photoOverlay.classList.add('show');
    setTool('btnOk', true);
    setRingPlaying(false);
    clearInterval(state.viewerTimer);
    state.viewerTimer = setInterval(() => { if (state.viewing) changePhoto(1, true); }, 2800);
    sfx('open');
    showToast('翻开回忆相册', '👌');
}

function changePhoto(dir) {
    if (!state.viewing) return;
    state.photoIndex = (state.photoIndex + dir + PHOTO_LIBRARY.length) % PHOTO_LIBRARY.length;
    renderBigPhoto();
    sfx('click');
}

function closeViewer() {
    if (!state.viewing) return;
    state.viewing = false;
    els.photoOverlay.classList.remove('show');
    setTool('btnOk', false);
    clearInterval(state.viewerTimer);
    state.viewerTimer = null;
    setRingPlaying(!state.paused);
    sfx('click');
}

/* ---------------- 7. HUD 状态 ---------------- */
function setHud(key, confidence) {
    const pct = Math.round(Math.max(0, Math.min(1, confidence || 0)) * 100);
    els.confidenceFill.style.width = pct + '%';
    els.confidenceText.textContent = pct + '%';
    if (state.hudKey === key) return;
    state.hudKey = key;
    const meta = GESTURE_META[key] || GESTURE_META.none;
    els.hudIcon.textContent = meta.icon;
    els.hudName.textContent = meta.name;
    els.hudDesc.textContent = meta.desc;
    els.hudIcon.classList.add('pop');
    setTimeout(() => els.hudIcon.classList.remove('pop'), 240);
    document.querySelectorAll('.guide-list li').forEach((li) => {
        li.classList.toggle('active', !!meta.guide && li.dataset.gesture === meta.guide);
    });
}

/* ---------------- 8. 手势判定 ---------------- */
function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function handScale(lm) { return Math.max(distance(lm[0], lm[9]), 0.001); }

// 用「指尖到手腕 / 指节到手腕」的比例判断伸展，手旋转时依然稳定
function extended(lm, tip, pip, mcp, scale) {
    return distance(lm[tip], lm[0]) > distance(lm[pip], lm[0]) * 1.13 &&
           distance(lm[tip], lm[mcp]) > scale * 0.34;
}

function classify(lm) {
    const s = handScale(lm);
    const f = {
        thumb: distance(lm[4], lm[17]) > distance(lm[3], lm[17]) * 1.06 && distance(lm[4], lm[5]) > s * 0.32,
        index:  extended(lm, 8, 6, 5, s),
        middle: extended(lm, 12, 10, 9, s),
        ring:   extended(lm, 16, 14, 13, s),
        pinky:  extended(lm, 20, 18, 17, s)
    };
    const upright = [f.index, f.middle, f.ring, f.pinky].filter(Boolean).length;
    let name = 'none';

    if (distance(lm[4], lm[8]) < s * 0.32 && f.middle && f.ring && f.pinky) name = 'ok';
    else if (f.index && f.middle && !f.ring && !f.pinky) name = 'scissors';
    else if (f.index && !f.middle && !f.ring && !f.pinky && !f.thumb) name = 'point';
    else if (f.thumb && upright === 0 && lm[4].y < lm[0].y - s * 0.35) name = 'thumbUp';
    else if (upright >= 4) name = 'open';
    else if (upright === 0) name = 'fist';

    return {
        name: name,
        scale: s,
        // 画面做了镜像，x 取反后与用户看到的方向一致
        palm: { x: 1 - (lm[0].x + lm[9].x) / 2, y: (lm[0].y + lm[9].y) / 2 },
        tip: { x: 1 - lm[8].x, y: lm[8].y }
    };
}

/* 稳定门限：手势需保持 hold 毫秒才触发，同一手势有冷却时间 */
class Gate {
    constructor(hold, cooldown) {
        this.hold = hold;
        this.cooldown = cooldown;
        this.name = null;
        this.since = 0;
        this.lastFired = 0;
    }
    check(name, active, now) {
        if (!active) { this.name = null; this.since = 0; return false; }
        if (this.name !== name) { this.name = name; this.since = now; }
        if (now - this.since < this.hold) return false;
        if (now - this.lastFired < this.cooldown) return false;
        this.lastFired = now;
        return true;
    }
}
const gates = {};
function fire(name, active, now) {
    if (!gates[name]) gates[name] = new Gate(name === 'wind' || name === 'twoFist' ? 200 : 120,
                                              name === 'wind' ? 2600 : name === 'twoFist' ? 1800 : 850);
    return gates[name].check(name, active, now);
}
const GESTURE_NAMES = ['open', 'scissors', 'ok', 'thumbUp', 'point', 'fist', 'wind', 'twoFist', 'close'];

/* 手掌轨迹：左右滑动（切图/转木马）与招手（换氛围）互不干扰 */
const motion = { samples: [], lastSwipe: 0, suppressedUntil: 0 };
const waveTracker = {
    samples: [], extrema: [], lastFire: 0,
    smoothX: null, dir: 0, curExtreme: null, lastExtremeX: null
};

function resetMotion() {
    motion.samples.length = 0;
    waveTracker.samples.length = 0;
    waveTracker.extrema.length = 0;
    waveTracker.smoothX = null;
    waveTracker.dir = 0;
    waveTracker.curExtreme = null;
    waveTracker.lastExtremeX = null;
    state.lastPalmX = null;
}

// 单向快速滑动：转木马 / 相册切图
function trackMotion(x, y, now, scale) {
    if (now < motion.suppressedUntil) { motion.samples.length = 0; return null; }
    motion.samples.push({ x: x, y: y, t: now });
    while (motion.samples.length && now - motion.samples[0].t > 900) motion.samples.shift();
    if (motion.samples.length < 5) return null;

    const first = motion.samples[0];
    const last = motion.samples[motion.samples.length - 1];
    const travel = last.x - first.x;
    const span = last.t - first.t;
    const yDrift = Math.abs(last.y - first.y);

    if (span >= 100 && Math.abs(travel) > scale * 0.85 &&
        yDrift < scale * 0.7 && now - motion.lastSwipe > 700) {
        motion.lastSwipe = now;
        motion.samples.length = 0;
        return travel > 0 ? 'swipe-right' : 'swipe-left';
    }
    return null;
}

// 招手换氛围：张开手掌 + 举在上半屏 + 大幅度来回摆动
function trackWave(primary, now) {
    const t = waveTracker;
    if (primary.name !== 'open' || primary.palm.y > 0.58) {
        t.samples.length = 0; t.extrema.length = 0;
        t.smoothX = null; t.dir = 0; t.curExtreme = null; t.lastExtremeX = null;
        return null;
    }

    const x = primary.palm.x;
    const s = primary.scale;
    t.smoothX = t.smoothX === null ? x : t.smoothX + (x - t.smoothX) * 0.45;
    if (t.curExtreme === null) { t.curExtreme = t.smoothX; t.lastExtremeX = t.smoothX; }
    t.samples.push({ x: t.smoothX, t: now });
    while (t.samples.length && now - t.samples[0].t > 1400) t.samples.shift();
    if (t.samples.length < 6) return null;

    const prev = t.samples[t.samples.length - 2];
    const d = t.smoothX - prev.x;
    if (Math.abs(d) > 0.004) {
        const nd = d > 0 ? 1 : -1;
        if (t.dir === 0) {
            t.dir = nd;
            t.curExtreme = t.smoothX;
        } else if (nd !== t.dir) {
            // 方向反转：只有摆幅足够大才记为一次有效折返
            if (Math.abs(t.curExtreme - t.lastExtremeX) > s * 0.85) {
                t.extrema.push({ x: t.curExtreme, t: now });
                t.lastExtremeX = t.curExtreme;
            }
            t.dir = nd;
            t.curExtreme = t.smoothX;
        } else if ((nd > 0 && t.smoothX > t.curExtreme) ||
                   (nd < 0 && t.smoothX < t.curExtreme)) {
            t.curExtreme = t.smoothX;
        }
    }

    // 3 个有效折返点 ≈ 两个完整来回，才触发换色
    if (t.extrema.length >= 3 && now - t.lastFire > 3000) {
        t.lastFire = now;
        motion.suppressedUntil = now + 500;
        t.samples.length = 0; t.extrema.length = 0;
        t.smoothX = null; t.dir = 0; t.curExtreme = null; t.lastExtremeX = null;
        return 'wave';
    }
    return null;
}

/* ---------------- 9. 摄像头骨架可视化 ---------------- */
const HAND_CONNECTIONS = [
    [0,1],[1,2],[2,3],[3,4],
    [0,5],[5,6],[6,7],[7,8],
    [5,9],[9,10],[10,11],[11,12],
    [9,13],[13,14],[14,15],[15,16],
    [13,17],[17,18],[18,19],[19,20],[0,17]
];
function drawHands(results) {
    const c = els.handCanvas;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    const lms = results.multiHandLandmarks || [];
    if (!lms.length) return;
    const accent = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#ff6b81';
    lms.forEach((lm) => {
        g.strokeStyle = accent;
        g.lineWidth = 1.6;
        g.shadowBlur = 7;
        g.shadowColor = accent;
        HAND_CONNECTIONS.forEach(([a, b]) => {
            g.beginPath();
            g.moveTo((1 - lm[a].x) * w, lm[a].y * h);
            g.lineTo((1 - lm[b].x) * w, lm[b].y * h);
            g.stroke();
        });
        lm.forEach((p, i) => {
            g.beginPath();
            g.arc((1 - p.x) * w, p.y * h, (i === 8 || i === 4) ? 3.2 : 2, 0, Math.PI * 2);
            g.fillStyle = (i === 8 || i === 4) ? '#ffffff' : accent;
            g.fill();
        });
    });
    g.shadowBlur = 0;
}

/* ---------------- 10. 结果处理主流程 ---------------- */
function onResults(results) {
    const now = Date.now();
    const lms = results.multiHandLandmarks || [];
    const count = lms.length;

    els.handCount.textContent = count + ' 只手';
    drawHands(results);

    const activeSet = new Set();
    let gestureEvent = null;
    let waveEvent = null;

    if (count === 0) {
        resetMotion();
        GESTURE_NAMES.forEach((name) => fire(name, false, now));
        setHud('none', 0);
    } else {
        if (!state.started) startExperience();

        const hands = lms.map(classify);
        const primary = hands[0];
        const handedness = results.multiHandedness && results.multiHandedness[0];
        const confidence = handedness ? (handedness.score || 0.9) : 0.9;

        // 双手手势优先级最高
        const twoOpen = count === 2 && hands.every((h) => h.name === 'open');
        const twoFist = count === 2 && hands.every((h) => h.name === 'fist');

        if (twoOpen) {
            activeSet.add('wind');
            setHud('wind', confidence);
            resetMotion();
        } else if (twoFist) {
            activeSet.add('twoFist');
            setHud('twoFist', confidence);
            resetMotion();
        } else {
            waveEvent = trackWave(primary, now);
            gestureEvent = waveEvent || trackMotion(primary.palm.x, primary.palm.y, now, primary.scale);
            if (state.viewing) {
                setHud(primary.name === 'fist' ? 'close'
                    : waveEvent ? 'wave'
                    : gestureEvent ? 'swipe' : primary.name, confidence);
                if (primary.name === 'fist') activeSet.add('close');
            } else {
                setHud(waveEvent ? 'wave' : primary.name, confidence);
                if (primary.name !== 'none') activeSet.add(primary.name);
            }
        }

        // 一次性更新全部门限，保持中的手势不会被重置计时
        const fired = {};
        GESTURE_NAMES.forEach((name) => { fired[name] = fire(name, activeSet.has(name), now); });

        if (fired.wind) triggerWind();
        if (fired.twoFist) {
            setLight(true);
            if (!state.paused) togglePause(true);
        }
        if (twoOpen || twoFist) return;

        if (state.viewing) {
            if (fired.close) closeViewer();
            else if (gestureEvent === 'swipe-left') changePhoto(-1);
            else if (waveEvent || gestureEvent === 'swipe-right') changePhoto(1);
            return;
        }

        /* --- 正常模式 --- */
        if (primary.name === 'open') {
            if (fired.open && state.lightOff) setLight(false);
            // 张开手掌时缓慢左右移动 = 手动转动八音盒
            if (state.lastPalmX !== null) {
                const dx = primary.palm.x - state.lastPalmX;
                if (Math.abs(dx) < 0.06) rotateRing(dx * 220);
            }
            state.lastPalmX = primary.palm.x;
        } else {
            state.lastPalmX = null;
        }

        if (primary.name === 'point') {
            updateFingerLight(primary.tip.x * W, primary.tip.y * H);
        }
        if (fired.scissors) triggerTakePhoto();
        if (fired.ok) openViewer();
        if (fired.thumbUp) triggerLike(primary.tip.x * W, primary.tip.y * H);
        if (fired.fist) togglePause();

        if (waveEvent) {
            cycleTheme();
        } else if (gestureEvent === 'swipe-left' || gestureEvent === 'swipe-right') {
            const dir = gestureEvent === 'swipe-right' ? 1 : -1;
            rotateRing(dir * 45);
            sfx('click');
            showToast(dir > 0 ? '向右转动八音盒' : '向左转动八音盒', '↔️');
        }
    }
}

/* ---------------- 11. 按钮 / 键盘 / 状态 ---------------- */
function handleAction(action) {
    startExperience();
    switch (action) {
        case 'photo':  triggerTakePhoto(); break;
        case 'wind':   triggerWind(); break;
        case 'pause':  togglePause(); break;
        case 'light':  setLight(!state.lightOff); break;
        case 'viewer': state.viewing ? closeViewer() : openViewer(); break;
        case 'like':   triggerLike(); break;
        case 'point':  demoPoint(); break;
    }
}

document.querySelectorAll('.tool').forEach((btn) => {
    btn.addEventListener('click', () => handleAction(btn.dataset.action));
});
els.introBtn.addEventListener('click', startExperience);

els.themeSwitch.querySelectorAll('.theme-dot').forEach((dot) => {
    dot.addEventListener('click', () => { startExperience(); cycleTheme(THEMES.findIndex((t) => t.id === dot.dataset.theme)); });
});

els.btnSound.addEventListener('click', () => {
    state.soundOn = !state.soundOn;
    els.btnSound.classList.toggle('off', !state.soundOn);
    els.btnSound.textContent = state.soundOn ? '♪' : '♩';
    fadeBgm(state.soundOn ? 0.55 : 0);
    if (state.soundOn) sfx('switch');
});

els.btnHelp.addEventListener('click', () => els.helpOverlay.classList.add('show'));
$('helpClose').addEventListener('click', () => els.helpOverlay.classList.remove('show'));
els.helpOverlay.addEventListener('click', (e) => { if (e.target === els.helpOverlay) els.helpOverlay.classList.remove('show'); });

els.camToggle.addEventListener('click', () => {
    els.cameraPreview.classList.toggle('collapsed');
    els.camToggle.textContent = els.cameraPreview.classList.contains('collapsed') ? '+' : '−';
});

$('photoPrev').addEventListener('click', () => changePhoto(-1));
$('photoNext').addEventListener('click', () => changePhoto(1));
$('photoClose').addEventListener('click', closeViewer);
els.photoOverlay.addEventListener('click', (e) => { if (e.target === els.photoOverlay) closeViewer(); });

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        closeViewer();
        els.helpOverlay.classList.remove('show');
        return;
    }
    if (e.key === 'Enter' && !state.started) { startExperience(); return; }
    if (e.key === 'ArrowLeft' && state.viewing) { changePhoto(-1); return; }
    if (e.key === 'ArrowRight' && state.viewing) { changePhoto(1); return; }
    const keyMap = {
        '1': 'photo', '2': 'wind', '3': 'pause', '4': 'light',
        '5': 'viewer', '6': 'like', '7': 'point', '0': 'light'
    };
    if (keyMap[e.key]) { handleAction(keyMap[e.key]); return; }
    if (e.key === 't' || e.key === 'T') cycleTheme();
    if (e.key === 'h' || e.key === 'H') els.helpOverlay.classList.toggle('show');
    if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); handleAction('pause'); }
});

/* ---------------- 12. 启动摄像头 ---------------- */
const videoElement = document.createElement('video');
videoElement.setAttribute('playsinline', '');
videoElement.muted = true;
videoElement.autoplay = true;

function setCameraStatus(text, cls) {
    els.cameraStatusText.textContent = text;
    els.cameraStatus.classList.remove('ready', 'failed');
    if (cls) els.cameraStatus.classList.add(cls);
    els.camFoot.textContent = text;
}

if (window.Hands && window.Camera) {
    const hands = new Hands({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`
    });
    hands.setOptions({
        maxNumHands: 2,
        modelComplexity: 1,
        minDetectionConfidence: 0.7,
        minTrackingConfidence: 0.7
    });
    hands.onResults(onResults);

    const camera = new Camera(videoElement, {
        onFrame: async () => { await hands.send({ image: videoElement }); },
        width: 640,
        height: 480
    });

    camera.start().then(() => {
        els.camBody.insertBefore(videoElement, els.handCanvas);
        videoElement.play().catch(() => {});
        setCameraStatus('手势追踪中', 'ready');
    }).catch((err) => {
        console.warn('摄像头启动失败：', err);
        setCameraStatus('镜头不可用 · 可用按钮体验', 'failed');
        showToast('未检测到摄像头，可用按钮操作', 'ⓘ');
    });
} else {
    setCameraStatus('识别库加载失败 · 可用按钮体验', 'failed');
}
