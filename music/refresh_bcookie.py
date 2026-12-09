import asyncio
import json
import os
from pathlib import Path

from bilibili_api import Credential

HERE = Path(__file__).resolve().parent
CRED_PATH = HERE / "credential.json"
COOKIES_PATH = HERE / "cookies.txt"


def open_private(path: Path):
    """以 0600 权限打开文件写入（凭据和 cookie 都不该被其他用户读到）。"""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.chmod(path, 0o600)
    return os.fdopen(fd, "w")

async def main():
    with open(CRED_PATH) as f:
        data = json.load(f)

    credential = Credential(
        sessdata=data["sessdata"],
        bili_jct=data["bili_jct"],
        buvid3=data["buvid3"],
        dedeuserid=data["dedeuserid"],
        ac_time_value=data["ac_time_value"],
    )

    # 检查是否需要刷新
    if await credential.check_refresh():
        print("Cookie 需要刷新，正在刷新...")
        await credential.refresh()
        print("刷新完成")

        # 更新保存的凭据（新的 refresh_token 必须存起来，下次要用）
        with open_private(CRED_PATH) as f:
            json.dump({
                "sessdata": credential.sessdata,
                "bili_jct": credential.bili_jct,
                "buvid3": credential.buvid3,
                "dedeuserid": credential.dedeuserid,
                "ac_time_value": credential.ac_time_value,
            }, f)
    else:
        print("Cookie 仍然有效，无需刷新")

    # 导出成 yt-dlp 需要的 Netscape 格式
    with open_private(COOKIES_PATH) as f:
        f.write("# Netscape HTTP Cookie File\n")
        f.write(f".bilibili.com\tTRUE\t/\tTRUE\t2147483647\tSESSDATA\t{credential.sessdata}\n")
        f.write(f".bilibili.com\tTRUE\t/\tTRUE\t2147483647\tbili_jct\t{credential.bili_jct}\n")
        f.write(f".bilibili.com\tTRUE\t/\tFALSE\t2147483647\tbuvid3\t{credential.buvid3}\n")
        f.write(f".bilibili.com\tTRUE\t/\tTRUE\t2147483647\tDedeUserID\t{credential.dedeuserid}\n")

    print(f"已导出到 {COOKIES_PATH}")

asyncio.run(main())