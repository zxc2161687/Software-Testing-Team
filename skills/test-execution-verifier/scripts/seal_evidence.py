#!/usr/bin/env python3
# 唯一相对来源文档的改动（经用户确认）：先写入 sealed_at，再计算哈希清单。
# 原因：原文先以 sealed_at=null 计算 run_manifest.json 哈希、随后再写入 sealed_at，
# 会使 verify_run.py 必然判定"密封文件被改：run_manifest.json"、exit 1。
# 其余逻辑逐字取自来源文档。
import argparse, json, os, hashlib, datetime

def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(8192), b""):
            h.update(b)
    return h.hexdigest()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    a = ap.parse_args()
    run_dir = a.run if os.path.isdir(a.run) else os.path.join("runs", a.run)
    manifest_path = os.path.join(run_dir, "run_manifest.json")
    m = json.load(open(manifest_path, encoding="utf-8"))
    if m.get("sealed_at"):
        raise SystemExit("已密封，禁止重复密封")

    # 先写入 sealed_at，使 manifest 内容为最终形态，再参与哈希计算。
    m["sealed_at"] = datetime.datetime.now().isoformat()
    json.dump(m, open(manifest_path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)

    lines = []
    for root, _, files in os.walk(run_dir):
        for fn in files:
            if fn == "manifest.sha256":
                continue
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, run_dir)
            lines.append(f"{sha256_file(full)}  {rel}")
    open(os.path.join(run_dir, "manifest.sha256"), "w", encoding="utf-8").write("\n".join(sorted(lines)))
    print(f"sealed {len(lines)} files")

if __name__ == "__main__":
    main()
