#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""md_to_xmind.py — 将「Xmind 导入格式 Markdown」确定性地转换为原生 .xmind。

用途：testpoint-analyzer Step 5 由 Markdown 源生成 .xmind，并在 --check 模式严格校验格式。

解析规则：
  - 第一个 `# ` 标题作为中心主题；无 `#` 时用 --root-title 或文件名。
  - `^(#{1,6})\s+文本` 标题：第 N 级标题 → 深度 N-1。
  - `^(\s*)([-*+]|\d+\.)\s+文本` 列表项：深度 = 最近标题深度 + 1 + (前导空格数 // 2)。
  - 忽略：空行、`---`、`>` 引用、``` 代码围栏、Markdown 表格行 `|...|`（--check 时表格行报错）。

--check 严格校验（任一失败 exit 2）：
  - 唯一 `# ` 中心主题且为第一行正文
  - 无 Markdown 表格行
  - 列表项缩进为 2 空格倍数
  - 层级 ≤ 4（根=0，max_depth ≤ 3）
  - 标题无跳级（# → ## → ### 连续）
  - 解析出子节点数 > 0

用法：
  python md_to_xmind.py --input in.md --output out.xmind [--sheet-title 测试点]
  python md_to_xmind.py --input in.md --check
"""
import argparse
import json
import os
import re
import sys
import uuid
from zipfile import ZipFile, ZIP_DEFLATED

HEADING_RE = re.compile(r'^(#{1,6})\s+(.*)$')
LIST_RE = re.compile(r'^(\s*)([-*+]|\d+[.)])\s+(.*)$')
CLEAN_RE = re.compile(r'<br\s*/?>', re.I)


def clean_text(text):
    text = CLEAN_RE.sub(' ', text)
    text = text.replace('**', '').replace('`', '')
    text = re.sub(r'\s+', ' ', text).strip()
    text = re.sub(r'^[\-#*+>]\s+', '', text)
    return text


def parse_markdown(path, root_title_override=None):
    with open(path, 'r', encoding='utf-8-sig') as f:
        lines = f.read().splitlines()

    root = {"title": clean_text(root_title_override) if root_title_override else None,
            "children": [], "depth": -1}
    stack = [root]
    last_heading_depth = -1
    in_fence = False
    count = 0

    for raw in lines:
        line = raw.rstrip()
        stripped = line.strip()
        if stripped.startswith('```'):
            in_fence = not in_fence
            continue
        if in_fence or not stripped:
            continue
        if stripped.startswith('---') or stripped.startswith('>') or stripped.startswith('|'):
            continue

        m = HEADING_RE.match(line)
        if m:
            depth = len(m.group(1)) - 1
            title = clean_text(m.group(2))
            if not title:
                continue
            if root["title"] is None and depth == 0:
                root["title"] = title
                stack = [root]
                last_heading_depth = 0
                continue
            node = {"title": title, "children": [], "depth": depth}
            _attach(stack, node)
            last_heading_depth = depth
            count += 1
            continue

        m = LIST_RE.match(line)
        if m:
            indent = len(m.group(1))
            title = clean_text(m.group(3))
            if not title:
                continue
            depth = last_heading_depth + 1 + (indent // 2)
            node = {"title": title, "children": [], "depth": depth}
            _attach(stack, node)
            count += 1
            continue

        if root["title"] is None:
            root["title"] = clean_text(stripped)

    if not root["title"]:
        root["title"] = os.path.splitext(os.path.basename(path))[0]
    return root, count + 1


def _attach(stack, node):
    while len(stack) > 1 and stack[-1]["depth"] >= node["depth"]:
        stack.pop()
    stack[-1]["children"].append(node)
    stack.append(node)


def to_topic(node):
    topic = {"id": uuid.uuid4().hex, "class": "topic", "title": node["title"]}
    if node.get("children"):
        topic["children"] = {"attached": [to_topic(c) for c in node["children"]]}
    return topic


def build_xmind(root, sheet_title):
    sheet = {"id": uuid.uuid4().hex, "class": "sheet", "title": sheet_title,
             "rootTopic": to_topic(root)}
    manifest = {"file-entries": {"content.json": {}, "metadata.json": {}}}
    metadata = {"creator": {"name": "testpoint-analyzer", "version": "1.1"}}
    return {"manifest": manifest, "metadata": metadata, "content": [sheet]}


def write_xmind(bundle, output_path):
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    with ZipFile(output_path, 'w', ZIP_DEFLATED) as z:
        z.writestr('manifest.json', json.dumps(bundle["manifest"], ensure_ascii=False))
        z.writestr('content.json', json.dumps(bundle["content"], ensure_ascii=False))
        z.writestr('metadata.json', json.dumps(bundle["metadata"], ensure_ascii=False))


def max_depth(n, d=0):
    return max([d] + [max_depth(c, d + 1) for c in n.get("children", [])])


def strict_validate(path, root, max_depth_allowed=3):
    problems = []
    with open(path, 'r', encoding='utf-8-sig') as f:
        lines = f.read().splitlines()

    h1 = [i for i, ln in enumerate(lines, 1) if ln.startswith('# ')]
    if not h1:
        problems.append("缺少 `# ` 中心主题")
    elif len(h1) > 1:
        problems.append(f"`# ` 中心主题不唯一，行号：{h1}")
    first = next((ln for ln in lines if ln.strip()), "")
    if not first.startswith('# '):
        problems.append("第一行正文不是 `# ` 中心主题")

    tbl = [i for i, ln in enumerate(lines, 1) if ln.lstrip().startswith('|')]
    if tbl:
        problems.append(f"存在 Markdown 表格行：{tbl[:5]}")

    bad_indent = [i for i, ln in enumerate(lines, 1)
                  if LIST_RE.match(ln) and len(LIST_RE.match(ln).group(1)) % 2 != 0]
    if bad_indent:
        problems.append(f"列表项缩进非 2 空格倍数：{bad_indent[:5]}")

    depth = max_depth(root)
    if depth > max_depth_allowed:
        problems.append(f"层级过深：{depth} > {max_depth_allowed}")

    levels = [len(m.group(1)) for ln in lines for m in [HEADING_RE.match(ln)] if m]
    jump, prev = [], 0
    for i, lv in enumerate(levels, 1):
        if prev and lv > prev + 1:
            jump.append((i, prev, lv))
        prev = lv
    if jump:
        problems.append(f"标题跳级：{jump[:5]}")

    if not root.get("children"):
        problems.append("未解析出任何子节点")
    return problems


def main():
    ap = argparse.ArgumentParser(description='Xmind 导入格式 Markdown → 原生 .xmind')
    ap.add_argument('--input', required=True)
    ap.add_argument('--output')
    ap.add_argument('--sheet-title', default='测试点')
    ap.add_argument('--root-title', default=None)
    ap.add_argument('--check', action='store_true')
    args = ap.parse_args()

    root, total = parse_markdown(args.input, args.root_title)
    print(json.dumps({
        "root": root["title"],
        "total_nodes": total,
        "top_branches": len(root.get("children", [])),
        "max_depth": max_depth(root),
        "top_branch_titles": [c["title"] for c in root.get("children", [])],
    }, ensure_ascii=False, indent=2))

    if args.check:
        problems = strict_validate(args.input, root)
        if problems:
            print("CHECK FAIL:", file=sys.stderr)
            for p in problems:
                print(f"- {p}", file=sys.stderr)
            sys.exit(2)
        print("CHECK OK")
        return

    if not args.output:
        print('ERROR: 需要 --output 指定输出 .xmind 路径', file=sys.stderr)
        sys.exit(2)
    if not root.get("children"):
        print('ERROR: 未解析出任何子节点，拒绝生成空脑图。', file=sys.stderr)
        sys.exit(2)

    write_xmind(build_xmind(root, args.sheet_title), args.output)
    print('WROTE', os.path.abspath(args.output))


if __name__ == '__main__':
    main()