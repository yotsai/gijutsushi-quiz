"""career-master の想定問題・骨子・解答例（Markdown）を、アプリの「答案を読む」用データ subjects/nijishi/reading.js に変換する。
使い方: python3 tools/practice_to_js.py <career-master/research/gijutsushi-cards/practice> subjects/nijishi/reading.js"""
import sys, os, re, json, html

src, dst = sys.argv[1], sys.argv[2]
rd = lambda p: open(os.path.join(src, p), encoding='utf-8').read()

def inline(s):
    s = html.escape(s, quote=False)
    s = re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', s)
    s = re.sub(r'`([^`]+)`', r'\1', s)
    s = re.sub(r'([^\s、。（）「」]+?)(?:_[^\s、。（）「」]*)?\.md', r'\1', s)   # ファイル名は拡張子と枝番を落とす（想定問題_10問.md→想定問題）
    return s

def tidy_skeleton(md):
    """骨子の「／」区切りと「①②③」の連続を、1項目1行の箇条書きに分ける（スマホで読みやすく）"""
    out = []
    for line in md.split('\n'):
        m = re.match(r'^(\s*)([-*]|\d+\.)\s+(.*)', line)
        if not m:
            out.append(line); continue
        ind, body = m.group(1), m.group(3)
        # 「解決策3つ：①…②…」のような丸数字の並びを分ける。①が出てくる位置より後ろだけ分け、「最重要＝③」のような単独の丸数字は分けない
        i1 = body.find('①')
        if i1 >= 0 and '②' in body[i1:]:
            head, tail = body[:i1], body[i1:]
            tail = re.sub(r'\s*(?=[②③④⑤⑥⑦⑧⑨])', '／', tail)
            body = head + '／' + tail if head.strip() else tail
        parts = [t.strip() for t in body.split('／') if t.strip()]
        if len(parts) <= 1:
            out.append(line); continue
        # 先頭が「〜3つ：最初の項目」の形なら、見出しと項目に分ける
        first = parts[0]
        j = first.rfind('：')
        if 0 <= j < len(first) - 1 and re.search(r'(つ|策|課題|リスク|懸念)[^：]*：$', first[:j + 1]):
            out.append(ind + '- ' + first[:j + 1]); parts[0] = first[j + 1:]; rest = parts
        else:
            out.append(ind + '- ' + first); rest = parts[1:]
        for t in rest:
            out.append(ind + '  - ' + t)
    return '\n'.join(out)

def md2html(md):
    """見出し・箇条書き（入れ子）・番号つき・段落・コードブロックだけを扱う簡易変換"""
    out, para, in_code, code = [], [], False, []
    def flush():
        if para: out.append('<p>' + '<br>'.join(inline(x) for x in para) + '</p>'); para.clear()
    for line in md.split('\n'):
        if line.startswith('```'):
            if in_code: out.append('<pre>' + html.escape('\n'.join(code)) + '</pre>'); code = []
            else: flush()
            in_code = not in_code; continue
        if in_code: code.append(line); continue
        m = re.match(r'^(#{2,4})\s+(.*)', line)
        if m: flush(); out.append('<h%d>%s</h%d>' % (len(m.group(1)) + 2, inline(m.group(2)), len(m.group(1)) + 2)); continue
        m = re.match(r'^(\s*)(?:[-*]|\d+\.)\s+(.*)', line)
        if m and not re.match(r'^\d+\.\s*\S', line.strip()) or (m and line.startswith(' ')):
            flush(); lvl = len(m.group(1)) // 2
            out.append('<div class="rl l%d">%s</div>' % (min(lvl, 3), inline(m.group(2)))); continue
        if not line.strip(): flush(); continue
        if line.strip() == '---': flush(); continue
        para.append(line.strip())
    flush()
    return ''.join(out)

# 問題文：### 見出しごと
qmd = rd('想定問題_10問.md')
city = re.search(r'## 答案で使い回す「架空の市」.*?\n(.*?)\n---', qmd, re.S).group(1)
qs = {}
for m in re.finditer(r'^### (\S+) (.*?)\n(.*?)(?=^### |^## |\Z)', qmd, re.S | re.M):
    qs[m.group(1)] = (m.group(2).strip(), m.group(3).strip())
# 骨子：## 見出しごと
import glob as _g
smd = '\n'.join(open(f, encoding='utf-8').read() for f in sorted(_g.glob(os.path.join(src, '骨子と解答例', '00_*骨子*.md'))))
sk = {}
for m in re.finditer(r'^## (\S+) (.*?)\n(.*?)(?=^## |^---|\Z)', smd, re.S | re.M):
    sk[m.group(1)] = m.group(3).strip()
KIND = lambda k: '必須Ⅰ' if k.startswith('Ⅰ') else ('選択Ⅱ-1' if k.startswith('Ⅱ-1') else ('選択Ⅱ-2' if k.startswith('Ⅱ') else '選択Ⅲ'))
items = []
for k, (title, body) in qs.items():
    a = rd('骨子と解答例/%s_解答例.md' % k)
    ans = a.split('## 答案', 1)[1].split('## 欄外メモ', 1)[0].strip()
    memo = a.split('## 欄外メモ', 1)[1].split('\n## 改訂v4', 1)[0]   # 改訂の作業記録はアプリに出さない
    # 出典の列挙（カードのファイル名と項目）はアプリでは省く
    memo = re.sub(r'^- 使った事実と出典：.*?(?=^- )', '', memo, flags=re.S | re.M).strip()
    # 「Ⅰ-Aと同じ」の設問を展開しない（問題文はそのまま）
    items.append({"id": k, "kind": KIND(k), "title": title,
                  "q": md2html(body), "sk": md2html(sk[k] if "①" not in sk[k] and "／" not in sk[k] or "<!-- 整形済み -->" in smd else tidy_skeleton(sk[k])), "ans": md2html(ans), "memo": md2html(memo)})
KORD = {'必須Ⅰ': 0, '選択Ⅱ-1': 1, '選択Ⅱ-2': 2, '選択Ⅲ': 3}   # 試験の科目順に並べる
items.sort(key=lambda x: (KORD[x['kind']], x['id']))
with open(dst, 'w', encoding='utf-8') as f:
    f.write('/* 自動生成（tools/practice_to_js.py）。元＝career-master/research/gijutsushi-cards/practice/。自作の想定問題・骨子・解答例 */\n')
    # 本番の進め方・書き方ガイドは市販書籍から学んだ内容を含むので公開版には入れない（past_to_json.py の非公開ファイルに入れる）
    # 出題傾向と対策（公開の過去問を自分で分析したもの）。個人の業務に触れる最後の節は公開版に入れない
    tp = os.path.join(src, '..', '出題傾向と対策.md')
    trend = ''
    if os.path.exists(tp):
        body = open(tp, encoding='utf-8').read().split('\n## あなたにとって')[0].split('\n## ', 1)
        trend = md2html('## ' + body[1]) if len(body) > 1 else ''
    f.write('const NJ_READ = ' + json.dumps({"city": md2html(city), "items": items, "trend": trend}, ensure_ascii=False) + ';\n')
print(len(items), [i['id'] for i in items])
