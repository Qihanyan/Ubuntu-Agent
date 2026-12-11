"""
下载工具：直接用 yt-dlp（Python 库）在 Bilibili 搜索并下载音频，转成 mp3。

以前走 n8n webhook → bilibili_mp3.zsh，问题是：
  - 多依赖一个服务，n8n 挂了只能看到"超时"
  - n8n 要等下载+转码全部完成才响应，慢一点的歌就超过 60s 超时
  - 脚本先下整个视频再转码，然后删掉目录里所有视频
现在只下音频流，由 yt-dlp 调 ffmpeg 直接转 mp3，出错时能把真实原因告诉 LLM。

依赖：pip install yt-dlp（定期 pip install -U yt-dlp，B 站反爬经常变），系统里要有 ffmpeg。
"""
import logging
import os
import shutil
from pathlib import Path
from typing import Any

import yt_dlp
from langchain_core.tools import tool
from pydantic import Field
from yt_dlp.utils import DownloadError

from tools.schemas import StrictModel, format_tool_validation_error

logger = logging.getLogger("music_agent.download")

# 新歌先落到 music_repo（rename / organize 工具的默认源目录），再由它们整理归档
DOWNLOAD_DIR = Path(os.environ.get("MUSIC_AGENT_DOWNLOAD_DIR", "/home/storage/music_repo"))

# B 站搜索接口对匿名请求经常返回 412，需要登录 cookie。
# 默认用 music/refresh_bcookie.py 导出的 cookies.txt，也可以用环境变量指定
_DEFAULT_COOKIES = Path(__file__).resolve().parents[2] / "music" / "cookies.txt"
COOKIES_FILE = Path(os.environ.get("BILI_COOKIES_FILE", str(_DEFAULT_COOKIES)))

MP3_BITRATE = "192"


class FetchMP3Input(StrictModel):
    song_info: str = Field(
        min_length=1,
        max_length=200,
        description="需要搜索并下载的歌曲信息，例如：'周杰伦 晴天'",
    )


class _YtdlpLogger:
    """把 yt-dlp 的输出接到 logging，不让它直接打到 stdout。"""

    def debug(self, msg: str) -> None:
        # yt-dlp 把普通信息也走 debug，统一降到 debug 级别
        logger.debug(msg)

    def info(self, msg: str) -> None:
        logger.info(msg)

    def warning(self, msg: str) -> None:
        logger.warning(msg)

    def error(self, msg: str) -> None:
        logger.error(msg)


def _ydl_options() -> Any:  # yt-dlp 的类型桩把参数写成 TypedDict，这里不跟它较劲
    opts: dict[str, Any] = {
        "format": "bestaudio/best",
        "noplaylist": True,
        "outtmpl": str(DOWNLOAD_DIR / "%(title)s.%(ext)s"),
        "postprocessors": [{
            "key": "FFmpegExtractAudio",
            "preferredcodec": "mp3",
            "preferredquality": MP3_BITRATE,
        }],
        "socket_timeout": 30,
        "retries": 3,
        "nocheckcertificate": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "logger": _YtdlpLogger(),
    }
    if COOKIES_FILE.is_file():
        opts["cookiefile"] = str(COOKIES_FILE)
    else:
        logger.warning(f"未找到 B 站 cookie 文件 {COOKIES_FILE}，匿名搜索可能被 412 拦截")
    return opts


def _explain(error: Exception) -> str:
    """把 yt-dlp 的报错翻成 LLM 能转述给用户的原因。"""
    msg = str(error)
    if "412" in msg:
        return ("B 站拦截了请求（HTTP 412）。通常是 cookie 过期或 yt-dlp 太旧："
                "运行 music/refresh_bcookie.py 刷新 cookie，或 pip install -U yt-dlp。")
    if "ffmpeg" in msg.lower() or "ffprobe" in msg.lower():
        return "转码失败：服务器上找不到 ffmpeg，需要先安装。"
    return f"下载失败：{msg}"


@tool("fetch_mp3", args_schema=FetchMP3Input)
def fetch_mp3_tool(song_info: str) -> str:
    """
    【工具功能描述】：
    当用户表达想听某首歌、下载某首音乐、或者搜索特定歌手/歌名的音频时调用此工具。
    注意：此工具不需要网址链接，只需要传入歌名或歌手信息（如 '周杰伦 晴天'）。
    下载完成后歌曲会出现在曲库里，可以用 search_music 播放。
    """
    if shutil.which("ffmpeg") is None:
        return "下载失败：服务器上找不到 ffmpeg，需要先安装。"
    if not DOWNLOAD_DIR.is_dir():
        return f"下载失败：下载目录 {DOWNLOAD_DIR} 不存在。"

    try:
        with yt_dlp.YoutubeDL(_ydl_options()) as ydl:
            # 先只搜索、不下载，拿到第一条结果
            result = ydl.extract_info(f"bilisearch1:{song_info}", download=False)
            entries = [e for e in (result or {}).get("entries") or [] if e]
            if not entries:
                return f"在 B 站没有搜到「{song_info}」，换个关键词试试（比如加上歌手名）。"
            video = entries[0]
            title = video.get("title") or song_info

            # 已经下过就不重复下载
            mp3_path = Path(ydl.prepare_filename(video)).with_suffix(".mp3")
            if mp3_path.exists():
                return f"「{title}」已经在曲库里了：{mp3_path.name}，不用重复下载。"

            logger.info(f"开始下载: {song_info} -> {title} ({video.get('webpage_url')})")
            ydl.process_ie_result(video, download=True)

        if not mp3_path.exists():
            return f"「{title}」下载过程没有报错，但没找到生成的 mp3 文件，请查看服务器日志。"
        logger.info(f"下载完成: {mp3_path}")
        return f"下载完成：「{title}」已保存为 {mp3_path.name}（{DOWNLOAD_DIR}）。现在可以用 search_music 播放。"

    except DownloadError as e:
        logger.warning(f"下载失败 {song_info}: {e}")
        return _explain(e)


# 参数不合法时把原因返回给 LLM，而不是抛异常
fetch_mp3_tool.handle_validation_error = format_tool_validation_error
