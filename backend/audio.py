"""
页面内播放：给搜索到的歌曲生成带签名、会过期的播放链接，并安全地把链接解析回真实文件。

为什么不用 JWT：<audio> 标签发请求时带不了 Authorization 头，只能把凭据放进 URL。
把登录 token 放进 URL 会被写进访问日志、浏览器历史，泄露后能冒充用户做任何事；
这里的签名只对"这个用户 + 这一个文件 + 这个过期时间"有效，泄露的影响小得多。
"""
import hashlib
import hmac
import time
from pathlib import Path
from urllib.parse import quote, urlencode

import settings
from tools.search import AUDIO_EXTENSIONS, SEARCH_LOCATIONS, Track

ROOTS: dict[str, Path] = {key: Path(real).resolve() for real, key in SEARCH_LOCATIONS.items()}

MEDIA_TYPES = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",   # 只当音频播放，<audio> 能播 mp4 容器里的音轨
    ".flac": "audio/flac",
    ".wav": "audio/wav",
}


def _signature(user_id: str, root: str, rel_path: str, expires: int) -> str:
    # 用独立前缀派生密钥，避免和 JWT 签名共用同一个用途
    key = f"audio-url:{settings.JWT_SECRET}".encode()
    msg = f"{user_id}\n{root}\n{rel_path}\n{expires}".encode()
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


def signed_url(user_id: str, track: Track) -> str:
    expires = int(time.time()) + settings.AUDIO_URL_TTL_SECONDS
    query = urlencode({"u": user_id, "exp": expires, "sig": _signature(user_id, track.root, track.rel_path, expires)})
    return f"/api/audio/{quote(track.root)}/{quote(track.rel_path)}?{query}"


def verify(user_id: str, root: str, rel_path: str, expires: int, sig: str) -> bool:
    if expires < time.time() or user_id not in settings.USERS:
        return False
    return hmac.compare_digest(sig, _signature(user_id, root, rel_path, expires))


def resolve_file(root: str, rel_path: str) -> Path | None:
    """解析成真实文件；不在根目录内（../、软链接逃逸）、不是音频、不存在都返回 None。"""
    base = ROOTS.get(root)
    if base is None:
        return None
    path = (base / rel_path).resolve()
    try:
        path.relative_to(base)
    except ValueError:
        return None
    if path.suffix.lower() not in AUDIO_EXTENSIONS or not path.is_file():
        return None
    return path


def track_payload(user_id: str, track: Track) -> dict:
    """推给前端的一条歌曲信息"""
    return {
        "title": track.title,
        "folder": track.folder,
        "format": Path(track.rel_path).suffix.lstrip(".").lower(),
        "url": signed_url(user_id, track),
    }
