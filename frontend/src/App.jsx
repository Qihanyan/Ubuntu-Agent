import { useState, useRef, useEffect, useCallback } from 'react';
import './App.css';
import { AudioEngine } from './audioEngine';
import { SonarStage, Spectrogram, VuMeters, Sparkline } from './Visuals';

const WS_URL = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws/chat`;
const TOKEN_KEY = 'music_agent_token';
const AUTH_FAILED_CODE = 4401;
const PING_INTERVAL_MS = 5000;
const PING_HISTORY = 36;

function loadToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function saveToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // 无痕模式等情况下存储不可用，只是下次需要重新登录
  }
}

const pad = (n) => String(n).padStart(2, '0');
const fmtClock = (d) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
const fmtDuration = (sec) => {
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
};
const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true" />
      <span className="brand-name">SONIQ</span>
      <span className="brand-sub">// MUSIC AGENT</span>
    </div>
  );
}

// ---------------------------------------------------------------
// 登录
// ---------------------------------------------------------------
function LoginForm({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!username || !password || loading) return;
    setLoading(true);
    setError('');
    try {
      const resp = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        // 422（参数校验失败）时 detail 是数组，只显示字符串形式的错误
        setError(typeof data.detail === 'string' ? data.detail : '用户名或密码格式不正确');
        return;
      }
      onLogin(data.token);
    } catch {
      setError('无法连接服务器');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-screen">
      <form className="login-card panel" onSubmit={handleSubmit}>
        <Brand />
        <p className="panel-label">AUTHENTICATE // 登录</p>
        <label className="field">
          <span>USER ID</span>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="用户名"
            autoComplete="username"
            autoFocus
          />
        </label>
        <label className="field">
          <span>PASSKEY</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="密码"
            autoComplete="current-password"
          />
        </label>
        {error && <div className="login-error" role="alert">{error}</div>}
        <button type="submit" className="btn-primary" disabled={loading}>
          {loading ? 'LINKING…' : 'ESTABLISH UPLINK'}
        </button>
      </form>
    </div>
  );
}

const endStreaming = (msgs) => msgs.map((m) => (m.streaming ? { ...m, streaming: false } : m));

// ---------------------------------------------------------------
// 主界面
// ---------------------------------------------------------------
function Console({ token, onLogout }) {
  const [engine] = useState(() => new AudioEngine());

  // 对话
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [status, setStatus] = useState('');
  const [connected, setConnected] = useState(false);
  const [user, setUser] = useState('');
  const wsRef = useRef(null);
  const logEndRef = useRef(null);
  const inputRef = useRef(null);

  // 播放
  const [search, setSearch] = useState({ query: '', total: 0, items: [] });
  const [queue, setQueue] = useState([]);
  const [current, setCurrent] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(NaN);
  const [volume, setVolume] = useState(0.8);
  const [playerError, setPlayerError] = useState('');
  const queueRef = useRef([]);
  const currentRef = useRef(-1);

  // 遥测
  const [now, setNow] = useState(() => new Date());
  const [connectedAt, setConnectedAt] = useState(null);
  const [pings, setPings] = useState([]);

  const startTrack = useCallback(
    (list, index) => {
      const track = list[index];
      if (!track) return;
      queueRef.current = list;
      currentRef.current = index;
      setQueue(list);
      setCurrent(index);
      setPlayerError('');
      engine.play(track.url).catch(() => {
        // 浏览器拦截自动播放时，等用户点播放键
        setPlaying(false);
      });
    },
    [engine],
  );

  const step = useCallback(
    (delta) => {
      const list = queueRef.current;
      if (!list.length) return;
      const next = currentRef.current + delta;
      if (next >= 0 && next < list.length) startTrack(list, next);
    },
    [startTrack],
  );

  const togglePlay = useCallback(() => {
    if (!queueRef.current.length) return;
    if (engine.el.paused) {
      const track = queueRef.current[currentRef.current];
      engine.play(engine.el.src ? undefined : track?.url).catch(() => setPlaying(false));
    } else {
      engine.pause();
    }
  }, [engine]);

  // <audio> 事件
  useEffect(() => {
    const el = engine.el;
    const onTime = () => setPosition(el.currentTime);
    const onDuration = () => setDuration(el.duration);
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => {
      setPlaying(false);
      step(1);
    };
    const onError = () => {
      if (!el.getAttribute('src')) return;
      setPlaying(false);
      setPlayerError('无法播放：链接可能已过期，请重新搜索 / Link expired, search again');
    };
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('durationchange', onDuration);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('ended', onEnded);
    el.addEventListener('error', onError);
    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('durationchange', onDuration);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('error', onError);
    };
  }, [engine, step]);

  useEffect(() => () => engine.destroy(), [engine]);

  useEffect(() => {
    engine.setVolume(volume);
  }, [engine, volume]);

  // WebSocket
  useEffect(() => {
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    // 第一条消息必须是鉴权消息，收到 auth_ok 后才算连上
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
    ws.onclose = (event) => {
      setConnected(false);
      setConnectedAt(null);
      if (event.code === AUTH_FAILED_CODE) onLogout();
    };

    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.type === 'auth_ok') {
        setConnected(true);
        setUser(data.user || '');
        setConnectedAt(Date.now());
      } else if (data.type === 'status') {
        setStatus(data.content);
      } else if (data.type === 'delta') {
        // 流式片段：追加到正在生成的那条，没有就新建一条
        setStatus('');
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant' && last.streaming) {
            return [...prev.slice(0, -1), { ...last, content: last.content + data.content }];
          }
          return [...prev, { role: 'assistant', content: data.content, streaming: true, at: new Date() }];
        });
      } else if (data.type === 'done') {
        setMessages(endStreaming);
      } else if (data.type === 'tracks') {
        const items = Array.isArray(data.items) ? data.items : [];
        setSearch({ query: data.query || '', total: data.total || 0, items });
        if (data.autoplay && items.length) startTrack(items, 0);
      } else if (data.type === 'message' || data.type === 'error') {
        // 出错时先结束正在生成的那条，避免错误文案被拼进去
        setMessages((prev) => [
          ...endStreaming(prev),
          { role: 'assistant', content: data.content, error: data.type === 'error', at: new Date() },
        ]);
        setStatus('');
      }
    };

    return () => ws.close();
  }, [token, onLogout, startTrack]);

  // 时钟
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // 延迟：定时请求 /health，记录真实往返时间
  useEffect(() => {
    let cancelled = false;
    const ping = async () => {
      const t0 = performance.now();
      try {
        await fetch('/health', { cache: 'no-store' });
        if (!cancelled) setPings((p) => [...p, performance.now() - t0].slice(-PING_HISTORY));
      } catch {
        // 一次失败不影响界面，下次再测
      }
    };
    ping();
    const id = setInterval(ping, PING_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, status]);

  // 快捷键：Space 播放/暂停，Esc 暂停（在输入框里则退出输入框），/ 聚焦输入框
  useEffect(() => {
    const onKey = (e) => {
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
      if (typing) {
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'Escape') {
        engine.pause();
      } else if (e.key === '/') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [engine, togglePlay]);

  const handleSend = (e) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text || !connected || !wsRef.current) return;
    setMessages((prev) => [...prev, { role: 'user', content: text, at: new Date() }]);
    wsRef.current.send(text);
    setInput('');
  };

  const latency = pings.length ? pings[pings.length - 1] : NaN;
  const jitter =
    pings.length > 1
      ? pings.slice(1).reduce((sum, v, i) => sum + Math.abs(v - pings[i]), 0) / (pings.length - 1)
      : NaN;
  const session = connectedAt ? (now.getTime() - connectedAt) / 1000 : NaN;
  const track = current >= 0 ? queue[current] : null;
  const progress = duration > 0 ? (position / duration) * 100 : 0;

  return (
    <div className="console">
      {/* 顶部状态栏 */}
      <header className="topbar">
        <Brand />
        <span className={`uplink ${connected ? 'on' : 'off'}`}>
          <span className="uplink-dot" />
          {connected ? 'ONLINE // SECURE UPLINK' : 'OFFLINE // RECONNECT'}
        </span>
        <dl className="readouts">
          <div>
            <dt>NODE</dt>
            <dd>{user || '—'}</dd>
          </div>
          <div>
            <dt>LATENCY</dt>
            <dd>{Number.isFinite(latency) ? `${latency.toFixed(0)} ms` : '—'}</dd>
          </div>
          <div>
            <dt>JITTER</dt>
            <dd>{Number.isFinite(jitter) ? `${jitter.toFixed(1)} ms` : '—'}</dd>
          </div>
          <div>
            <dt>UTC</dt>
            <dd>{fmtClock(now)}</dd>
          </div>
        </dl>
      </header>

      <main className="grid">
        {/* 左：对话 */}
        <section className="panel transcript" aria-label="Conversation">
          <div className="panel-head">
            <h2 className="panel-label">NEURAL TRANSCRIPT // LIVE</h2>
            <span className={`chip ${status ? 'busy' : ''}`}>{status ? 'PROCESSING' : 'IDLE'}</span>
          </div>
          <div className="log" aria-live="polite">
            {messages.length === 0 && (
              <p className="log-empty">
                Ask me to play, find or download a song — or just chat.
                <br />
                试试「播放 晴天」「晴天在哪个文件夹」「下载 周杰伦 稻香」
              </p>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`log-line ${m.role} ${m.error ? 'error' : ''}`}>
                <div className="log-meta">
                  <span>{m.role === 'user' ? '› USER' : '‹ AGENT'}</span>
                  {m.at && <time>{fmtTime(m.at)}</time>}
                </div>
                <div className="log-text">
                  {m.content}
                  {m.streaming && <span className="caret" />}
                </div>
              </div>
            ))}
            {status && <div className="log-status">{status}</div>}
            <div ref={logEndRef} />
          </div>
          <form className="composer" onSubmit={handleSend}>
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={connected ? 'Message · 输入消息…  ( / )' : 'Connecting…'}
              disabled={!connected}
              aria-label="Message"
            />
            <button type="submit" className="btn-primary" disabled={!connected || !input.trim()}>
              SEND
            </button>
          </form>
        </section>

        {/* 中：HUD 舞台 */}
        <section className="panel stage" aria-label="Visualizer">
          <span className="bracket tl" />
          <span className="bracket tr" />
          <span className="bracket bl" />
          <span className="bracket br" />
          <SonarStage engine={engine} />
          <div className="stage-caption">
            {track ? (
              <>
                <span className="stage-state">{playing ? '▶ NOW PLAYING' : '❚❚ PAUSED'}</span>
                <span className="stage-title">{track.title}</span>
                <span className="stage-folder">⌖ {track.folder}</span>
              </>
            ) : (
              <span className="stage-state">AWAITING SIGNAL</span>
            )}
          </div>
        </section>

        {/* 右：曲目 + 遥测 */}
        <aside className="side">
          <section className="panel tracks" aria-label="Search results">
            <div className="panel-head">
              <h2 className="panel-label">TRACK LOCATOR</h2>
              <span className="chip">{search.total ? `${search.total} HIT${search.total > 1 ? 'S' : ''}` : 'NO QUERY'}</span>
            </div>
            {search.query && (
              <p className="tracks-query">
                QUERY <strong>{search.query}</strong>
                {search.total > search.items.length && ` · showing ${search.items.length}`}
              </p>
            )}
            <ol className="track-list">
              {search.items.length === 0 && (
                <li className="track-empty">{search.query ? '没有找到匹配的歌曲 / No matches' : '让我帮你找歌 · Ask me to find a song'}</li>
              )}
              {search.items.map((t, i) => {
                const isCurrent = track && t.url === track.url;
                return (
                  <li key={t.url}>
                    <button
                      type="button"
                      className={`track ${isCurrent ? 'current' : ''}`}
                      onClick={() => (isCurrent ? togglePlay() : startTrack(search.items, i))}
                      title={`${t.folder}/${t.title}.${t.format}`}
                    >
                      <span className="track-idx">{isCurrent && playing ? <span className="eq" /> : pad(i + 1)}</span>
                      <span className="track-body">
                        <span className="track-title">{t.title}</span>
                        <span className="track-folder">⌖ {t.folder}</span>
                      </span>
                      <span className="track-fmt">{t.format}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>

          <section className="panel telemetry" aria-label="Audio telemetry">
            <div className="panel-head">
              <h2 className="panel-label">AUDIO TELEMETRY</h2>
              <span className={`chip ${playing ? 'live' : ''}`}>{playing ? 'SIGNAL' : 'STANDBY'}</span>
            </div>
            <VuMeters engine={engine} />
            <div className="subhead">SPECTRAL DENSITY</div>
            <Spectrogram engine={engine} />
            <div className="subhead">
              UPLINK LATENCY
              <span>{Number.isFinite(latency) ? `${latency.toFixed(0)} ms` : '—'}</span>
            </div>
            <Sparkline values={pings} />
          </section>
        </aside>
      </main>

      {/* 底部播放坞 */}
      <footer className="dock">
        <div className="transport">
          <button type="button" className="btn-icon" onClick={() => step(-1)} disabled={current <= 0} aria-label="Previous">
            ⏮
          </button>
          <button
            type="button"
            className={`btn-play ${playing ? 'on' : ''}`}
            onClick={togglePlay}
            disabled={!queue.length}
            aria-label={playing ? 'Pause' : 'Play'}
          >
            {playing ? '❚❚' : '▶'}
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={() => step(1)}
            disabled={current < 0 || current >= queue.length - 1}
            aria-label="Next"
          >
            ⏭
          </button>
        </div>

        <div className="progress-wrap">
          <div className="now">
            <span className="now-title">{track ? track.title : 'No track loaded'}</span>
            <span className="now-hint">{playerError || 'SPACE PLAY/PAUSE · ESC PAUSE · / TYPE'}</span>
          </div>
          <div className="progress">
            <span>{fmtDuration(position)}</span>
            <input
              type="range"
              min="0"
              max="100"
              step="0.1"
              value={progress}
              style={{ '--p': `${progress}%` }}
              onChange={(e) => {
                if (duration > 0) engine.seek((Number(e.target.value) / 100) * duration);
              }}
              disabled={!track || !(duration > 0)}
              aria-label="Seek"
            />
            <span>{fmtDuration(duration)}</span>
          </div>
        </div>

        <label className="volume">
          <span>VOL</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={volume}
            style={{ '--p': `${volume * 100}%` }}
            onChange={(e) => setVolume(Number(e.target.value))}
            aria-label="Volume"
          />
        </label>

        <div className="session">
          <span>SESSION</span>
          <strong>{fmtDuration(session)}</strong>
        </div>

        <button type="button" className="btn-danger" onClick={onLogout}>
          DISCONNECT
        </button>
      </footer>
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState(loadToken);

  const handleLogin = (newToken) => {
    saveToken(newToken);
    setToken(newToken);
  };

  // 保持引用稳定，避免 Console 的 useEffect 因为 onLogout 变化而重连
  const handleLogout = useCallback(() => {
    saveToken('');
    setToken('');
  }, []);

  if (!token) return <LoginForm onLogin={handleLogin} />;
  return <Console token={token} onLogout={handleLogout} />;
}
