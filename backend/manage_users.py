"""
sudo .venv/bin/python manage_users.py add <用户名>   # 添加用户或修改密码，写入用户文件（默认 /etc/hyan/users.json）
.venv/bin/python manage_users.py list               # 列出已有用户名
.venv/bin/python manage_users.py hash               # 只输出 bcrypt 哈希，不写文件
.venv/bin/python manage_users.py secret             # 生成 JWT 密钥，写入环境变量 MUSIC_AGENT_JWT_SECRET

用户文件位置由环境变量 MUSIC_AGENT_USERS_FILE 决定，默认 /etc/hyan/users.json。
文件权限设为 0640、属组为服务用户组（默认 hyan_ai，可用 --group 指定），服务能读、其他用户读不到。
"""
import argparse
import getpass
import json
import os
import secrets
import shutil
import sys
import tempfile

import bcrypt

import settings
from auth import BCRYPT_MAX_BYTES, USERNAME_RE


def ask_password_hash() -> str:
    pw = getpass.getpass("密码: ")
    if not pw:
        sys.exit("密码不能为空")
    if pw != getpass.getpass("再输一次: "):
        sys.exit("两次输入不一致")
    if len(pw.encode()) > BCRYPT_MAX_BYTES:
        sys.exit(f"密码过长（bcrypt 上限 {BCRYPT_MAX_BYTES} 字节）")
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()


def write_users(path: str, users: dict[str, str], group: str) -> None:
    """先写临时文件再改名，避免写到一半时服务读到残缺文件。"""
    directory = os.path.dirname(path) or "."
    os.makedirs(directory, mode=0o750, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".users-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(users, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.chmod(tmp, 0o640)
        try:
            shutil.chown(tmp, group=group)
            shutil.chown(directory, group=group)
        except (LookupError, PermissionError) as e:
            print(f"提示：无法把属组设为 {group}（{e}），请确认服务用户能读取 {path}")
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def main() -> None:
    parser = argparse.ArgumentParser(description="管理登录用户", usage=__doc__)
    parser.add_argument("cmd", choices=["add", "list", "hash", "secret"])
    parser.add_argument("username", nargs="?")
    parser.add_argument("--group", default="hyan_ai", help="服务运行用的用户组，需要能读取用户文件")
    args = parser.parse_args()

    if args.cmd == "hash":
        print(ask_password_hash())
    elif args.cmd == "secret":
        print(secrets.token_urlsafe(48))
    elif args.cmd == "list":
        print(f"用户文件：{settings.USERS_FILE}")
        for name in sorted(settings.USERS):
            print(f"- {name}")
        if not settings.USERS:
            print("（没有用户）")
    elif args.cmd == "add":
        name = args.username or ""
        if not USERNAME_RE.match(name):
            sys.exit("用户名不合法：只能用小写字母、数字、_、-，3~32 位，例如 marina")
        users = dict(settings.USERS)
        action = "修改密码" if name in users else "添加用户"
        users[name] = ask_password_hash()
        try:
            write_users(settings.USERS_FILE, users, args.group)
        except PermissionError:
            sys.exit(f"没有权限写入 {settings.USERS_FILE}，请用 sudo 运行")
        print(f"已{action}：{name}（{settings.USERS_FILE}）")
        print("重启服务后生效：sudo systemctl restart hyan")


if __name__ == "__main__":
    main()
