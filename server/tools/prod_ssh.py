"""
生产服务器 SSH 辅助脚本（乡善集部署用）

用途：通过 paramiko 连接 8.140.54.21 执行命令 / 上传文件。
密码从环境变量读取，不写进脚本。

用法：
  set SSH_HOST=8.140.54.21
  set SSH_USER=root
  set SSH_PASS=***
  python server/tools/prod_ssh.py exec "docker compose ps"
  python server/tools/prod_ssh.py put "C:\\path\\file" "/remote/path"
  python server/tools/prod_ssh.py putdir "C:\\local\\dir" "/remote/dir"
"""
import os
import sys
import posixpath
import paramiko

# Windows 控制台默认 GBK，服务器输出含箭头/框线等字符会抛 UnicodeEncodeError
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

HOST = os.environ.get('SSH_HOST', '8.140.54.21')
USER = os.environ.get('SSH_USER', 'root')
PASS = os.environ.get('SSH_PASS', '')
PORT = int(os.environ.get('SSH_PORT', '22'))


def connect(timeout=30):
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(
        hostname=HOST, port=PORT, username=USER, password=PASS,
        timeout=timeout, banner_timeout=timeout, auth_timeout=timeout,
        look_for_keys=False, allow_agent=False,
    )
    return client


def run(client, cmd, timeout=600):
    print(f'$ {cmd}', flush=True)
    stdin, stdout, stderr = client.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode('utf-8', 'replace')
    err = stderr.read().decode('utf-8', 'replace')
    code = stdout.channel.recv_exit_status()
    if out:
        print(out, flush=True)
    if err.strip():
        print('[stderr]', err, flush=True)
    print(f'[exit {code}]', flush=True)
    return code, out, err


def put(client, local, remote):
    sftp = client.open_sftp()
    remote_dir = posixpath.dirname(remote)
    if remote_dir:
        try:
            sftp.stat(remote_dir)
        except IOError:
            client.exec_command(f'mkdir -p {remote_dir}')[1].channel.recv_exit_status()
    sftp.put(local, remote)
    sftp.close()
    print(f'uploaded {local} -> {remote}', flush=True)


def putdir(client, local, remote):
    sftp = client.open_sftp()
    count = 0
    for root, dirs, files in os.walk(local):
        rel = os.path.relpath(root, local)
        target_dir = remote if rel == '.' else posixpath.join(remote, rel.replace('\\', '/'))
        try:
            sftp.stat(target_dir)
        except IOError:
            client.exec_command(f'mkdir -p {target_dir}')[1].channel.recv_exit_status()
        for name in files:
            sftp.put(os.path.join(root, name), posixpath.join(target_dir, name))
            count += 1
    sftp.close()
    print(f'uploaded {count} files -> {remote}', flush=True)


def main():
    if not PASS:
        print('SSH_PASS 未设置', file=sys.stderr)
        sys.exit(2)
    action = sys.argv[1] if len(sys.argv) > 1 else 'exec'
    client = connect()
    try:
        if action == 'exec':
            code = 0
            for cmd in sys.argv[2:]:
                code, _, _ = run(client, cmd)
            sys.exit(code)
        elif action == 'put':
            put(client, sys.argv[2], sys.argv[3])
        elif action == 'putdir':
            putdir(client, sys.argv[2], sys.argv[3])
        elif action == 'putdirsftp':
            # 逐文件上传（putdir 的变体，保留目录结构）
            putdir(client, sys.argv[2], sys.argv[3])
        else:
            print('未知动作', file=sys.stderr)
            sys.exit(2)
    finally:
        client.close()


if __name__ == '__main__':
    main()
