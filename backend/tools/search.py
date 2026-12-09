from dataclasses import dataclass
from pathlib import Path
from typing import Type

from langchain_core.tools import BaseTool
from opencc import OpenCC
from pydantic import BaseModel, Field

from tools.schemas import StrictModel, ToolValidationHandler, format_tool_validation_error

# 真实目录 -> 对外使用的根目录代号（出现在播放链接里，不暴露真实路径）
SEARCH_LOCATIONS = {
    "/home/storage/music": "music",
    "/home/storage/music_repo": "music_repo",
}

AUDIO_EXTENSIONS = {".mp3", ".mp4", ".flac", ".m4a", ".wav"}

MAX_TRACKS = 20  # 返回给前端 / LLM 的最多条数

# 繁转简 / 简转繁 两个转换器
t2s = OpenCC('t2s')  # 繁体 -> 简体
s2t = OpenCC('s2t')  # 简体 -> 繁体


def normalize_variants(text: str) -> set[str]:
    """返回一个词的所有繁简变体，用于匹配时全部尝试"""
    simplified = t2s.convert(text)
    traditional = s2t.convert(text)
    return {text.lower(), simplified.lower(), traditional.lower()}


@dataclass(frozen=True)
class Track:
    title: str      # 文件名（不含扩展名）
    root: str       # 根目录代号，如 "music"
    rel_path: str   # 相对根目录的路径（posix 格式），如 "周杰伦/晴天.mp3"

    @property
    def folder(self) -> str:
        """所在位置，给用户看的：根目录代号 + 子目录"""
        parent = Path(self.rel_path).parent.as_posix()
        return self.root if parent == "." else f"{self.root}/{parent}"


def find_tracks(query: str) -> tuple[int, list[Track]]:
    """返回 (命中总数, 前 MAX_TRACKS 条)。query 与文件名做繁简不敏感的子串匹配。"""
    query_variants = normalize_variants(query)
    matches: list[Track] = []

    for real_path, root_key in SEARCH_LOCATIONS.items():
        base = Path(real_path)
        if not base.exists():
            continue

        for file_path in base.rglob("*"):
            if not (file_path.is_file() and file_path.suffix.lower() in AUDIO_EXTENSIONS):
                continue
            filename_variants = normalize_variants(file_path.stem)
            # 只要 query 的任一变体，是文件名任一变体的子串，就算命中
            if any(qv in fv for qv in query_variants for fv in filename_variants):
                matches.append(Track(
                    title=file_path.stem,
                    root=root_key,
                    rel_path=file_path.relative_to(base).as_posix(),
                ))

    matches.sort(key=lambda t: (t.folder, t.title))
    return len(matches), matches[:MAX_TRACKS]


def format_tracks(query: str, total: int, tracks: list[Track]) -> str:
    """给 LLM 看的结果：只有歌名和位置。可播放列表由后端另外推给前端。"""
    if not tracks:
        return f"未找到与 '{query}' 匹配的歌曲。"
    lines = [f"{i + 1}. {t.title}（位置：{t.folder}）" for i, t in enumerate(tracks)]
    more = f"（只列出前 {len(tracks)} 首）" if total > len(tracks) else ""
    return (
        f"找到 {total} 首匹配歌曲{more}，已在页面的播放列表中显示，用户点击即可播放：\n"
        + "\n".join(lines)
    )


class SearchMusicInput(StrictModel):
    # min_length=1：空字符串是任何文件名的子串，会匹配全部文件
    query: str = Field(min_length=1, max_length=100, description="用户想搜索的歌曲名、歌手名或关键词")
    autoplay: bool = Field(
        default=False,
        description="用户明确想马上听/播放时为 true（会自动播放第一首）；只是查找、定位位置时为 false",
    )


class SearchMusicTool(BaseTool):
    name: str = "search_music"
    description: str = (
        "当用户想要查找/搜索/定位/播放某首已经下载过的歌曲时使用（而不是下载新歌）。"
        "支持繁简体自动匹配，会模糊匹配歌手名或歌曲名，返回歌曲名称和所在位置；"
        "结果会显示在页面播放列表里，用户可以直接点击播放。"
    )
    args_schema: Type[BaseModel] = SearchMusicInput
    handle_validation_error: ToolValidationHandler = format_tool_validation_error

    def _run(self, query: str, autoplay: bool = False) -> str:
        return format_tracks(query, *find_tracks(query))
