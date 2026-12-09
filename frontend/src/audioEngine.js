// 页面内播放器：一个 <audio> 元素 + Web Audio 分析节点。
// 可视化组件每帧从这里读取频谱 / 波形 / 左右声道电平，不经过 React 状态，避免每帧重渲染。
//
// AudioContext 必须在用户手势之后创建（浏览器自动播放策略），所以延迟到第一次 play() 时才建。

export class AudioEngine {
  constructor() {
    this.el = new Audio();
    this.el.preload = 'metadata';
    this.ctx = null;
    this.analyser = null;
    this.left = null;
    this.right = null;
    this.freq = new Uint8Array(1024);
    this.wave = new Uint8Array(2048);
    this.leftBuf = new Float32Array(1024);
    this.rightBuf = new Float32Array(1024);
  }

  _ensureGraph() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return; // 不支持 Web Audio 时照常播放，只是没有可视化
    this.ctx = new Ctx();
    const source = this.ctx.createMediaElementSource(this.el);

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.78;

    const splitter = this.ctx.createChannelSplitter(2);
    this.left = this.ctx.createAnalyser();
    this.right = this.ctx.createAnalyser();
    this.left.fftSize = this.right.fftSize = 1024;

    source.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
    source.connect(splitter);
    splitter.connect(this.left, 0);
    splitter.connect(this.right, 1);
  }

  async play(url) {
    this._ensureGraph();
    if (this.ctx?.state === 'suspended') await this.ctx.resume();
    if (url && this.el.src !== new URL(url, window.location.href).href) {
      this.el.src = url;
    }
    await this.el.play();
  }

  pause() {
    this.el.pause();
  }

  stop() {
    this.el.pause();
    this.el.removeAttribute('src');
    this.el.load();
  }

  setVolume(v) {
    this.el.volume = Math.max(0, Math.min(1, v));
  }

  seek(seconds) {
    if (Number.isFinite(seconds)) this.el.currentTime = seconds;
  }

  get active() {
    return Boolean(this.analyser) && !this.el.paused;
  }

  // 0..255 频谱，长度 analyser.frequencyBinCount
  readFrequency() {
    if (!this.analyser) return null;
    this.analyser.getByteFrequencyData(this.freq);
    return this.freq;
  }

  // 0..255 时域波形，128 为静音
  readWaveform() {
    if (!this.analyser) return null;
    this.analyser.getByteTimeDomainData(this.wave);
    return this.wave;
  }

  // 左右声道 dBFS（约 -60..0）；单声道音源时左右相同
  readLevels() {
    if (!this.left) return [-Infinity, -Infinity];
    const rms = (node, buf) => {
      node.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
      return 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-6);
    };
    return [rms(this.left, this.leftBuf), rms(this.right, this.rightBuf)];
  }

  destroy() {
    this.stop();
    this.ctx?.close();
  }
}
