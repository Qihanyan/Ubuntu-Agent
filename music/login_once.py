"""扫码登录 B 站，把凭据保存到本脚本同目录的 credential.json。

不用 bilibili_api 的 QrCodeLogin：它只从响应体的 url 字段里解析 SESSDATA 等，
而 B 站现在通过 Set-Cookie 头下发，导致保存下来的 sessdata 为空。
这里直接调用 passport 接口，优先读 Set-Cookie，url 参数作为后备。

依赖（装在 music/.venv 里）：curl_cffi、qrcode
"""
import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import qrcode
from curl_cffi import requests

CRED_PATH = Path(__file__).resolve().parent / "credential.json"

GENERATE_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate?source=main-fe-header"
POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll"
SPI_URL = "https://api.bilibili.com/x/frontend/finger/spi"

CODE_OK = 0
CODE_EXPIRED = 86038
CODE_SCANNED = 86090      # 已扫码，等待在手机上确认
CODE_NOT_SCANNED = 86101


def main() -> int:
    s = requests.Session(impersonate="chrome")
    s.headers.update({"Referer": "https://www.bilibili.com/"})

    gen = s.get(GENERATE_URL).json()
    if gen.get("code") != 0:
        print(f"生成二维码失败: {gen}")
        return 1
    qr_url = gen["data"]["url"]
    qr_key = gen["data"]["qrcode_key"]

    qr = qrcode.QRCode(border=1)
    qr.add_data(qr_url)
    qr.print_ascii(invert=True)
    print("用手机 B 站 App 扫码并确认登录（二维码约 3 分钟内有效）...")

    scanned_notified = False
    while True:
        time.sleep(2)
        resp = s.get(POLL_URL, params={"qrcode_key": qr_key})
        data = resp.json().get("data") or {}
        code = data.get("code")

        if code == CODE_NOT_SCANNED:
            continue
        if code == CODE_SCANNED:
            if not scanned_notified:
                print("已扫码，请在手机上确认...")
                scanned_notified = True
            continue
        if code == CODE_EXPIRED:
            print("二维码已过期，请重新运行。")
            return 1
        if code != CODE_OK:
            print(f"登录失败: code={code} message={data.get('message')}")
            return 1
        break

    # 优先用 Set-Cookie（已存进 session 的 cookie jar），url 参数作为后备
    jar = {c.name: c.value for c in s.cookies.jar}
    url_params = {k.lower(): v[0] for k, v in parse_qs(urlsplit(data.get("url", "")).query).items()}

    def pick(name: str) -> str:
        return jar.get(name) or url_params.get(name.lower(), "")

    cred = {
        "sessdata": pick("SESSDATA"),
        "bili_jct": pick("bili_jct"),
        "dedeuserid": pick("DedeUserID"),
        "buvid3": jar.get("buvid3", ""),
        "ac_time_value": data.get("refresh_token", ""),
    }

    if not cred["buvid3"]:
        try:
            cred["buvid3"] = s.get(SPI_URL).json()["data"]["b_3"]
        except Exception as e:  # buvid3 不影响登录态，拿不到也继续
            print(f"获取 buvid3 失败（可忽略）: {e}")

    missing = [k for k in ("sessdata", "bili_jct", "dedeuserid", "ac_time_value") if not cred[k]]
    if missing:
        print(f"登录返回成功，但缺少字段: {missing}。未写入文件。")
        print(f"收到的 cookie 名称: {sorted(jar)}；url 参数名称: {sorted(url_params)}")
        return 1

    # 先建好 0600 的文件再写入，避免凭据短暂以默认权限落盘
    fd = os.open(CRED_PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(cred, f)
    os.chmod(CRED_PATH, 0o600)

    print(f"登录成功！凭据已保存到 {CRED_PATH}")
    print("字段长度:", {k: len(v) for k, v in cred.items()})
    return 0


if __name__ == "__main__":
    sys.exit(main())
