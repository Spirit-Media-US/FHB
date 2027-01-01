#!/usr/bin/env python3
"""Generates the /who-speaks-in-scripture/ data (unit 2gm, 2026-10-31): per-book words and verses
spoken by our Father, the Son and the Holy Spirit, MEASURED from the LOCKED English canon's
Divine Voice Color tags. Writes src/data/who-speaks.json and public/data/who-speaks-by-book.csv.

READ-ONLY on canon. Same counting as dvc_claim.py / fhb-edition.py `_dvc_figures_at` (build_book._speech_spans:
FRAGMENT level, words over merged spans, a verse counts for a speaker when any fragment is his), but
split per book, taken from the locked tree AT THE LOCK COMMIT (not the live community tree, which has
moved since the lock). Refuses to write unless the book sums equal the locked `dvc_figures` field
(whole-canon figures: never mixed with edition numbers).

  python3 scripts/gen-who-speaks.py          write both files
  python3 scripts/gen-who-speaks.py --check  exit 1 if the committed files differ from a fresh measurement
  python3 scripts/gen-who-speaks.py --selftest-names  prove the names reconcile REFUSES an altered count
  python3 scripts/gen-who-speaks.py --selftest-stats  prove the by-the-numbers reconcile REFUSES an altered count
  python3 scripts/gen-who-speaks.py --selftest-plan   prove the 365-day plan reconcile REFUSES a tampered plan (unit 2hi)
  python3 scripts/gen-who-speaks.py --selftest-trivia prove the trivia reconcile REFUSES an answer that is not its source (3co-1)

Unit 2gz (2026-11-01) adds measure_names(): how the locked English text NAMES the Father (/names-of-god-the-father/).
Same locked tree, same refusal pattern. METHOD (documented on the page too, reproducible from this file):
  1. Token = the capitalised word Father (or Father's); the plural Fathers is human and never counted.
  2. Term = the words that directly precede it, read back from the token: an optional epithet word (only
     words that the text itself puts between a determiner and Father, collected in pass 1) and then the
     determiner (our/your/my/the/his/her/their/no/a/one/O). No determiner and no epithet = bare "Father".
  3. Overlay (NOT additive, same tokens): the word(s) after the token when it continues "Father of ...".
  4. Every token lands in exactly one term; the term counts must equal an independent raw recount of the
     token regex over the same text, per book and in total, and the verse total must equal the locked
     whole-canon verse figure. Anything else refuses to write.
"""
import collections, csv, glob, importlib.util, io, json, os, re, subprocess, sys, tarfile, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANON_REPO = "/home/deploy/bin/tools-api"
LOCKED_TREE = "pipelines/translation/output/locked"
STATE = f"{CANON_REPO}/pipelines/translation/output/CANON_EDITION_STATE.json"
BB = "/home/deploy/projects/fhb-print-bible/build_book.py"
SNAKE = {"jesus_words": "jesusWords", "son_words": "sonWords", "father_words": "fatherWords", "spirit_words": "spiritWords"}
NAMES = {"F": "father", "S": "son", "H": "spirit"}
JSON_OUT = os.path.join(ROOT, "src/data/who-speaks.json")
CSV_OUT = os.path.join(ROOT, "public/data/who-speaks-by-book.csv")
CSV_FIELDS = ["book", "testament", "father_words", "father_verses", "son_words", "son_verses",
              "spirit_words", "spirit_verses", "book_verses", "read_url"]


def measure():
    st = json.load(open(STATE, encoding="utf-8"))
    if st.get("state") != "locked":
        raise SystemExit("gen-who-speaks: canon edition is not locked; refusing")
    fig = st["dvc_figures"]
    commit, version = st["locked_commit"], st["version"]
    spec = importlib.util.spec_from_file_location("_bb", BB)
    bb = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(bb)
    except SystemExit:
        pass
    order = json.load(open(os.path.join(ROOT, "src/lib/bible_structure.json")))["order"]
    r = subprocess.run(["git", "-C", CANON_REPO, "archive", commit, LOCKED_TREE], capture_output=True)
    if r.returncode:
        raise SystemExit("gen-who-speaks: cannot read locked tree: " + r.stderr.decode()[:300])
    books = {}
    with tempfile.TemporaryDirectory() as td:
        with tarfile.open(fileobj=io.BytesIO(r.stdout)) as tf:
            tf.extractall(td, filter="data")
        base = os.path.join(td, LOCKED_TREE)
        for f in sorted(glob.glob(os.path.join(base, "*", "[0-9]*.json"))):
            book = os.path.basename(os.path.dirname(f))
            b = books.setdefault(book, {"words": collections.Counter(), "verses": collections.Counter(), "book_verses": 0})
            for v in json.load(open(f, encoding="utf-8")).get("verses") or []:
                if not isinstance(v, dict):
                    continue
                b["book_verses"] += 1
                nv = {"text": v.get("fhb_text") or ""}
                for s, c in SNAKE.items():
                    if v.get(s):
                        nv[c] = v[s]
                if not any(nv.get(x) for x in bb.SPEECH_FIELDS):
                    continue
                seen = set()
                for a, z, who in bb._speech_spans(nv, nv["text"]):
                    who = who.rstrip("B")
                    b["words"][who] += len(nv["text"][a:z].split())
                    seen.add(who)
                for who in seen:
                    b["verses"][who] += 1
    if sorted(books) != sorted(order):
        raise SystemExit("gen-who-speaks: book list differs from bible_structure order")
    rows = []
    for i, name in enumerate(order):
        b = books[name]
        row = {"book": name, "testament": "OT" if i < 39 else "NT", "book_verses": b["book_verses"],
               "read_url": "https://fathersheartbible.com/read/" + name.lower().replace(" ", "-") + "/"}
        for k, n in NAMES.items():
            row[f"{n}_words"], row[f"{n}_verses"] = b["words"][k], b["verses"][k]
        rows.append(row)
    tot = {n: {"words": sum(r_[f"{n}_words"] for r_ in rows), "verses": sum(r_[f"{n}_verses"] for r_ in rows)}
           for n in NAMES.values()}
    for n, label in (("father", "Father"), ("son", "Son"), ("spirit", "Spirit")):
        for k in ("words", "verses"):
            if tot[n][k] != fig[label][k]:
                raise SystemExit(f"gen-who-speaks: {label} {k}: books sum to {tot[n][k]:,} but the locked "
                                 f"figures field says {fig[label][k]:,}. Refusing to write mismatched numbers.")
    canon_verses = sum(r_["book_verses"] for r_ in rows)
    if canon_verses != fig["_canon"]["verses"]:
        raise SystemExit(f"gen-who-speaks: canon verses {canon_verses} != locked {fig['_canon']['verses']}")
    data = {"edition": version, "locked_commit": commit, "measured_from": "locked English canon, Divine Voice Color tags",
            "totals": tot, "canon": {"books": len(rows), "verses": canon_verses}, "rows": rows}
    buf = io.StringIO()
    w = csv.DictWriter(buf, CSV_FIELDS, lineterminator="\n")
    w.writeheader()
    w.writerows([{k: r_[k] for k in CSV_FIELDS} for r_ in rows])
    return json.dumps(data, indent="\t", ensure_ascii=False) + "\n", buf.getvalue()


# ---------------------------------------------------------------- unit 2gz: names of the Father
NAMES_JSON = os.path.join(ROOT, "src/data/names-of-the-father.json")
NAMES_CSV = os.path.join(ROOT, "public/data/names-of-the-father-terms.csv")
NAMES_BOOK_CSV = os.path.join(ROOT, "public/data/names-of-the-father-by-book.csv")
TOKEN = re.compile(r"(?<![\w’'])Father(?:’s|'s)?(?![\w’'])")
DETS = {"our", "your", "my", "his", "her", "their", "the", "a", "no", "one", "o"}
SPLIT = re.compile(r"[\s—–-]+")
WORD = re.compile(r"[^A-Za-z]")
# Context words reported beside the term table (word counts, not referent counts: "Lord" also names the Son).
CONTEXT = {"God": re.compile(r"\bGod(?:’s|'s)?\b"), "Lord": re.compile(r"\bLord(?:’s|'s)?\b"),
           "LORD": re.compile(r"\bLORD\b")}


def _slug(book):
    return book.lower().replace(" ", "-")


def _locked_chapters(commit):
    """Yield (book, chapter_number, [verse_text...]) from the locked tree AT THE LOCK COMMIT."""
    r = subprocess.run(["git", "-C", CANON_REPO, "archive", commit, LOCKED_TREE], capture_output=True)
    if r.returncode:
        raise SystemExit("gen-who-speaks: cannot read locked tree: " + r.stderr.decode()[:300])
    out = []
    with tempfile.TemporaryDirectory() as td:
        with tarfile.open(fileobj=io.BytesIO(r.stdout)) as tf:
            tf.extractall(td, filter="data")
        base = os.path.join(td, LOCKED_TREE)
        for f in sorted(glob.glob(os.path.join(base, "*", "[0-9]*.json"))):
            d = json.load(open(f, encoding="utf-8"))
            vs = [(v.get("verse"), v.get("fhb_text") or "") for v in (d.get("verses") or []) if isinstance(v, dict)]
            out.append((os.path.basename(os.path.dirname(f)), int(os.path.basename(f)[:-5]), vs))
    return out


_TOK = re.compile(r"[A-Za-z]+(?:[\u2019'][A-Za-z]+)?|[,;:.!?\"\u201c\u201d()\u2014\u2013]")


def _prev_words(text, end):
    """Words before `end`, lowercased; any punctuation or dash is kept as the break marker '|'."""
    return [("|" if not x[0].isalpha() else x.lower()) for x in _TOK.findall(text[:end])]


def _classify(text, m, mods):
    """Term for one Father token: [epithet words] + determiner + 'Father'. Reads back at most 2 epithets,
    never across punctuation or a dash."""
    prev = _prev_words(text, m.start())
    chain = []
    i = len(prev) - 1
    while i >= 0 and len(chain) < 2 and prev[i] in mods and prev[i] not in DETS:
        chain.insert(0, prev[i])
        i -= 1
    det = prev[i] if i >= 0 and prev[i] in DETS else ""
    parts = ([det] if det else []) + chain
    parts = ["O" if x == "o" else x for x in parts]
    return (" ".join(parts) + " Father").strip() if parts else "Father"


def _epithets(chapters):
    """Pass 1: words the text itself places between a determiner and Father (DET w Father, no punctuation)."""
    c = collections.Counter()
    for _b, _n, vs in chapters:
        for _v, t in vs:
            for m in TOKEN.finditer(t):
                p = _prev_words(t, m.start())
                if len(p) >= 2 and p[-1] not in DETS and p[-1] != "|" and p[-2] in DETS:
                    c[p[-1]] += 1
    return c


def reconcile_names(data, fig, raw_total, raw_by_book):
    """Refuse (SystemExit) unless every term count reconciles. Pure, so selftest can feed it a tampered copy."""
    rows = data["terms"]
    tot = sum(r_["count"] for r_ in rows)
    if tot != raw_total or tot != data["totals"]["tokens"]:
        raise SystemExit(f"gen-who-speaks: terms sum to {tot:,} but the independent recount says {raw_total:,}")
    for b, n in raw_by_book.items():
        got = sum(r_["by_book"].get(b, 0) for r_ in rows)
        if got != n:
            raise SystemExit(f"gen-who-speaks: {b}: terms sum to {got} but recount says {n}")
    for r_ in rows:
        if sum(r_["by_book"].values()) != r_["count"]:
            raise SystemExit(f"gen-who-speaks: term {r_['term']!r}: by-book sums differ from its count")
    if data["canon"]["verses"] != fig["_canon"]["verses"] or data["canon"]["books"] != fig["_canon"]["books"]:
        raise SystemExit("gen-who-speaks: names canon size != locked whole-canon figure")


def measure_names():
    st = json.load(open(STATE, encoding="utf-8"))
    if st.get("state") != "locked":
        raise SystemExit("gen-who-speaks: canon edition is not locked; refusing")
    fig, commit, version = st["dvc_figures"], st["locked_commit"], st["version"]
    order = json.load(open(os.path.join(ROOT, "src/lib/bible_structure.json")))["order"]
    chapters = _locked_chapters(commit)
    epi = _epithets(chapters)
    mods = set(epi)
    terms = {}
    raw_by_book, verses_total, ctx = collections.Counter(), 0, collections.Counter()
    verse_hits, first = collections.defaultdict(set), {}
    of = collections.defaultdict(lambda: collections.Counter())
    ofcount = collections.Counter()
    book_verses = collections.Counter()
    for book, ch, vs in chapters:
        for vn, t in vs:
            verses_total += 1
            book_verses[book] += 1
            for k, rx in CONTEXT.items():
                ctx[k] += len(rx.findall(t))
            toks = list(TOKEN.finditer(t))
            raw_by_book[book] += len(TOKEN.findall(t))   # independent recount path
            for m in toks:
                term = _classify(t, m, mods)
                d = terms.setdefault(term, {"term": term, "count": 0, "by_book": collections.Counter()})
                d["count"] += 1
                d["by_book"][book] += 1
                verse_hits[term].add((book, ch, vn))
                first.setdefault(term, (order.index(book), ch, vn, book))
                nxt = t[m.end():].lstrip()
                if re.match(r"of\b", nxt):
                    tail = re.sub(r"^of\s+", "", nxt)
                    mm = re.match(r"[A-Za-z]+", tail)
                    key = mm.group(0) if mm else "?"
                    if key.lower() in DETS or key in ("all",):
                        key = "(a possessive or 'the' phrase)"
                    of[key][book] += 1
                    ofcount[key] += 1
    if sorted(raw_by_book) != sorted(order) or len(book_verses) != 66:
        raise SystemExit("gen-who-speaks: book list differs from bible_structure order")
    rows = []
    for term, d in sorted(terms.items(), key=lambda kv: (-kv[1]["count"], kv[0])):
        bo = sorted(d["by_book"].items(), key=lambda kv: (-kv[1], order.index(kv[0])))
        fb = first[term][3]
        rows.append({"term": term, "count": d["count"], "verses": len(verse_hits[term]),
                     "books": len(d["by_book"]), "top_books": [{"book": b, "count": n} for b, n in bo[:3]],
                     "by_book": dict(d["by_book"]),
                     "first_read_url": f"https://fathersheartbible.com/read/{_slug(fb)}/{first[term][1]}/",
                     "first_ref": f"{fb} {first[term][1]}:{first[term][2]}"})
    all_hits = set().union(*verse_hits.values())
    overlay = [{"term": ("Father of this (people Israel)" if k == "this" else f"Father of {k}") if not k.startswith("(") else "Father of " + k, "count": n,
                "books": len(of[k]), "top_books": [{"book": b, "count": c} for b, c in
                                                   sorted(of[k].items(), key=lambda kv: (-kv[1], order.index(kv[0])))[:3]]}
               for k, n in sorted(ofcount.items(), key=lambda kv: (-kv[1], kv[0]))]
    book_rows = []
    for i, name in enumerate(order):
        r_ = {"book": name, "testament": "OT" if i < 39 else "NT", "tokens": sum(t_["by_book"].get(name, 0) for t_ in rows),
              "book_verses": book_verses[name], "read_url": f"https://fathersheartbible.com/read/{_slug(name)}/"}
        r_["verses_naming"] = len({h for h in all_hits if h[0] == name})
        book_rows.append(r_)
    abba = sum(len(re.findall(r"\bAbba\b", t)) for _b, _n, vs in chapters for _v, t in vs)
    data = {"edition": version, "locked_commit": commit,
            "measured_from": "locked English canon, fhb_text, capitalised token Father",
            "totals": {"tokens": sum(r_["count"] for r_ in rows), "verses_naming": len(all_hits), "terms": len(rows),
                       "abba": abba, "context_words": dict(ctx)},
            "canon": {"books": len(book_verses), "verses": verses_total},
            "epithets": dict(sorted(epi.items(), key=lambda kv: (-kv[1], kv[0]))),
            "terms": rows, "overlay": overlay, "books": book_rows}
    reconcile_names(data, fig, sum(raw_by_book.values()), dict(raw_by_book))
    tbuf = io.StringIO()
    w = csv.writer(tbuf, lineterminator="\n")
    w.writerow(["term", "count", "verses", "books", "top_books", "by_book", "first_ref", "first_read_url"])
    for r_ in rows:
        w.writerow([r_["term"], r_["count"], r_["verses"], r_["books"],
                    "; ".join(f"{x['book']} {x['count']}" for x in r_["top_books"]),
                    "; ".join(f"{b} {n}" for b, n in sorted(r_["by_book"].items(), key=lambda kv: order.index(kv[0]))), r_["first_ref"], r_["first_read_url"]])
    bbuf = io.StringIO()
    w = csv.writer(bbuf, lineterminator="\n")
    w.writerow(["book", "testament", "father_names", "verses_naming_the_father", "book_verses", "read_url"])
    for r_ in book_rows:
        w.writerow([r_["book"], r_["testament"], r_["tokens"], r_["verses_naming"], r_["book_verses"], r_["read_url"]])
    return (json.dumps(data, indent="\t", ensure_ascii=False) + "\n", tbuf.getvalue(), bbuf.getvalue(),
            fig, sum(raw_by_book.values()), dict(raw_by_book))


def selftest_names():
    """Failure path: an altered count MUST be refused. Exit 0 only if the reconcile fires on each defect."""
    j, _t, _b, fig, raw, rb = measure_names()
    good = json.loads(j)
    reconcile_names(good, fig, raw, rb)           # untouched must pass
    defects = {}
    d = json.loads(j); d["terms"][0]["count"] += 1; defects["term count +1 (count != by_book)"] = d
    d = json.loads(j); d["terms"][0]["count"] += 1; d["terms"][0]["by_book"]["Matthew"] += 1; defects["term+book +1 (vs recount)"] = d
    d = json.loads(j); d["canon"]["verses"] += 1; defects["canon verses +1 (vs locked figure)"] = d
    for name, d in defects.items():
        try:
            reconcile_names(d, fig, raw, rb)
        except SystemExit as e:
            print("REFUSED as required:", name, "->", str(e)[:90])
            continue
        print("NOT REFUSED (selftest FAILS):", name)
        sys.exit(1)
    print("selftest-names: untouched passes; 3/3 altered copies refused")


# ---------------------------------------------------------------- unit 2hh: the Bible by the numbers
STATS_JSON = os.path.join(ROOT, "src/data/bible-by-the-numbers.json")
STATS_BOOK_CSV = os.path.join(ROOT, "public/data/bible-by-the-numbers-by-book.csv")
STATS_CHAPTER_CSV = os.path.join(ROOT, "public/data/bible-by-the-numbers-by-chapter.csv")
READ = "https://fathersheartbible.com/read/"


def _ties(rows, key, pick):
    """Every row that ties for the max/min of key (pick = max or min). Ties are reported, never broken silently."""
    best = pick(key(r_) for r_ in rows)
    return [r_ for r_ in rows if key(r_) == best]


def reconcile_stats(data, fig, raw_words_by_book, raw_chapters_by_book, struct_chapters):
    """Refuse (SystemExit) unless every figure reconciles. Pure, so selftest can feed it a tampered copy."""
    bks = data["books"]
    for b in bks:
        n = b["book"]
        if b["words"] != raw_words_by_book[n]:
            raise SystemExit(f"gen-who-speaks: {n}: words {b['words']:,} but the independent recount says {raw_words_by_book[n]:,}")
        if b["chapters"] != raw_chapters_by_book[n] or b["chapters"] != struct_chapters[n]:
            raise SystemExit(f"gen-who-speaks: {n}: chapters {b['chapters']} != recount {raw_chapters_by_book[n]} / structure {struct_chapters[n]}")
        chs = [c for c in data["chapters"] if c["book"] == n]
        if sum(c["verses"] for c in chs) != b["verses"] or sum(c["words"] for c in chs) != b["words"] or len(chs) != b["chapters"]:
            raise SystemExit(f"gen-who-speaks: {n}: chapter rows do not sum to the book row")
    t = data["totals"]
    if sum(b["verses"] for b in bks) != t["verses"] or sum(b["words"] for b in bks) != t["words"] or sum(b["chapters"] for b in bks) != t["chapters"]:
        raise SystemExit("gen-who-speaks: book rows do not sum to the totals")
    if t["verses"] != fig["_canon"]["verses"] or t["chapters"] != fig["_canon"]["chapters"] or len(bks) != fig["_canon"]["books"]:
        raise SystemExit(f"gen-who-speaks: stats verses/chapters/books {t['verses']}/{t['chapters']}/{len(bks)} != locked whole-canon figure {fig['_canon']}")
    if t["words"] != sum(raw_words_by_book.values()):
        raise SystemExit("gen-who-speaks: total words != independent recount")


# ---- unit 3ad (pmseoaeo 2026-11-13, decision B): how often the text tells someone not to be afraid.
# RULE (published on the page): count every "fear not", "do not fear", "do not be afraid" and "don't be afraid"
# that is a COMMAND; leave out the places where the same words DESCRIBE people ("they do not fear God").
# No grammar guess decides that: the statements are NAMED below, and the reconcile refuses when (a) a named
# statement no longer holds the phrase, or (b) any occurrence follows a WORD other than the reviewed joiners
# (so / and) and is not named. A new edition that moves a phrase therefore stops the build for a human read.
FEAR_RE = re.compile(r"\b(fear not|do not fear|do not be afraid|don[\u2019']t be afraid)\b", re.I)
FEAR_STATEMENTS = {("Exodus", 9, 30), ("Ecclesiastes", 8, 13), ("Isaiah", 63, 17), ("Malachi", 3, 5)}
FEAR_JOINERS = {"so", "and"}


def _fear_key(m):
    p = m.group(1).lower().replace("\u2019", "'")
    return "don't be afraid" if p.startswith("don") else p


def measure_fear_not(vrows):
    by_phrase, by_book, verses, excluded, unreviewed, raw = collections.Counter(), collections.Counter(), set(), [], [], 0
    for r_ in vrows:
        ref = (r_["book"], r_["chapter"], r_["verse"])
        for m in FEAR_RE.finditer(r_["text"]):
            raw += 1
            if ref in FEAR_STATEMENTS:
                excluded.append({"book": ref[0], "chapter": ref[1], "verse": ref[2], "phrase": _fear_key(m)})
                continue
            w = re.findall(r"[A-Za-z]+$", r_["text"][:m.start()].rstrip())
            if w and w[0].lower() not in FEAR_JOINERS:
                unreviewed.append(f"{ref[0]} {ref[1]}:{ref[2]} ('{w[0]} {m.group(1)}')")
            by_phrase[_fear_key(m)] += 1
            by_book[ref[0]] += 1
            verses.add(ref)
    return {"rule": "Every \u201cfear not\u201d, \u201cdo not fear\u201d, \u201cdo not be afraid\u201d and \u201cdon\u2019t be afraid\u201d said as a command, counted in the locked English text; the places where the same words describe people are left out and listed.",
            "occurrences": sum(by_phrase.values()), "verses": len(verses),
            "by_phrase": dict(sorted(by_phrase.items(), key=lambda kv: -kv[1])),
            "books": len(by_book), "excluded_statements": excluded,
            "_raw_matches": raw, "_unreviewed": unreviewed}


def reconcile_fear_not(f):
    if f["_unreviewed"]:
        raise SystemExit("gen-who-speaks: fear-not: unreviewed phrase after a word (command or statement? read it, then name it): " + "; ".join(f["_unreviewed"]))
    hit = {(e["book"], e["chapter"], e["verse"]) for e in f["excluded_statements"]}
    if hit != FEAR_STATEMENTS:
        raise SystemExit(f"gen-who-speaks: fear-not: named statements without the phrase: {sorted(FEAR_STATEMENTS - hit)}")
    if f["occurrences"] + len(f["excluded_statements"]) != f["_raw_matches"] or sum(f["by_phrase"].values()) != f["occurrences"]:
        raise SystemExit("gen-who-speaks: fear-not: counted + excluded != raw matches")


def measure_stats():
    st = json.load(open(STATE, encoding="utf-8"))
    if st.get("state") != "locked":
        raise SystemExit("gen-who-speaks: canon edition is not locked; refusing")
    fig, commit, version = st["dvc_figures"], st["locked_commit"], st["version"]
    struct = json.load(open(os.path.join(ROOT, "src/lib/bible_structure.json")))
    order = struct["order"]
    chapters = _locked_chapters(commit)
    chrows, vrows, skipped = [], [], []
    for book, ch, vs in chapters:
        w = sum(len(t.split()) for _v, t in vs)
        chrows.append({"book": book, "chapter": ch, "verses": len(vs), "words": w,
                       "read_url": f"{READ}{_slug(book)}/{ch}/"})
        nums = sorted(v for v, _t in vs)
        miss = [i for i in range(1, nums[-1] + 1) if i not in set(nums)]
        if miss:
            skipped.append({"book": book, "chapter": ch, "numbers": miss})
        for vn, t in vs:
            vrows.append({"book": book, "chapter": ch, "verse": vn, "words": len(t.split()), "chars": len(t), "text": t})
    brows = []
    for i, name in enumerate(order):
        cs = [c for c in chrows if c["book"] == name]
        lv = _ties(cs, lambda c: c["verses"], max)[0]
        lw = _ties(cs, lambda c: c["words"], max)[0]
        brows.append({"book": name, "testament": "OT" if i < 39 else "NT", "chapters": len(cs),
                      "verses": sum(c["verses"] for c in cs), "words": sum(c["words"] for c in cs),
                      "longest_chapter": lw["chapter"], "longest_chapter_words": lw["words"],
                      "read_url": f"{READ}{_slug(name)}/"})
    ext = {}
    for label, rows, key in (("chapter_by_verses", chrows, lambda r_: r_["verses"]), ("chapter_by_words", chrows, lambda r_: r_["words"]),
                             ("verse_by_words", vrows, lambda r_: r_["words"]), ("verse_by_chars", vrows, lambda r_: r_["chars"]),
                             ("book_by_chapters", brows, lambda r_: r_["chapters"]), ("book_by_verses", brows, lambda r_: r_["verses"]),
                             ("book_by_words", brows, lambda r_: r_["words"])):
        ext[label] = {"longest": _ties(rows, key, max), "shortest": _ties(rows, key, min)}
    otw = sum(b["words"] for b in brows if b["testament"] == "OT")
    ntw = sum(b["words"] for b in brows if b["testament"] == "NT")
    data = {"edition": version, "locked_commit": commit,
            "measured_from": "locked English canon, fhb_text, words split on whitespace",
            "totals": {"books": len(brows), "chapters": len(chrows), "verses": len(vrows), "words": otw + ntw,
                       "ot": {"books": 39, "chapters": sum(b["chapters"] for b in brows if b["testament"] == "OT"),
                              "verses": sum(b["verses"] for b in brows if b["testament"] == "OT"), "words": otw},
                       "nt": {"books": 27, "chapters": sum(b["chapters"] for b in brows if b["testament"] == "NT"),
                              "verses": sum(b["verses"] for b in brows if b["testament"] == "NT"), "words": ntw},
                       "distinct_verse_texts": len({v_["text"] for v_ in vrows})},
            "canon": {"books": len(brows), "verses": len(vrows)},
            "skipped_numbers": skipped,
            "extremes": {k: {side: [{kk: vv for kk, vv in r_.items()} for r_ in rows_] for side, rows_ in v.items()} for k, v in ext.items()},
            "books": brows, "chapters": chrows}
    # independent recount: re-read the same locked text through a different path (regex tokens, file structure)
    raw_w = collections.Counter()
    raw_c = collections.Counter()
    for book, _ch, vs in chapters:
        raw_c[book] += 1
        for _v, t in vs:
            raw_w[book] += len(re.findall(r"\S+", t))
    reconcile_stats(data, fig, dict(raw_w), dict(raw_c), struct["chapters"])
    fear = measure_fear_not(vrows)
    reconcile_fear_not(fear)
    data["fear_not"] = {k: v for k, v in fear.items() if not k.startswith("_")}
    bb = io.StringIO()
    w = csv.writer(bb, lineterminator="\n")
    w.writerow(["book", "testament", "chapters", "verses", "words", "longest_chapter", "longest_chapter_words", "read_url"])
    for r_ in brows:
        w.writerow([r_["book"], r_["testament"], r_["chapters"], r_["verses"], r_["words"], r_["longest_chapter"],
                    r_["longest_chapter_words"], r_["read_url"]])
    cb = io.StringIO()
    w = csv.writer(cb, lineterminator="\n")
    w.writerow(["book", "chapter", "verses", "words", "read_url"])
    for r_ in chrows:
        w.writerow([r_["book"], r_["chapter"], r_["verses"], r_["words"], r_["read_url"]])
    return (json.dumps(data, indent="\t", ensure_ascii=False) + "\n", bb.getvalue(), cb.getvalue(),
            fig, dict(raw_w), dict(raw_c), struct["chapters"])


def selftest_stats():
    """Failure path: an altered count MUST be refused, naming the book. Exit 0 only if every defect is refused."""
    j, _b, _c, fig, rw, rc, sc = measure_stats()
    reconcile_stats(json.loads(j), fig, rw, rc, sc)   # untouched must pass
    defects = {}
    d = json.loads(j); d["books"][0]["verses"] += 1; defects["Genesis verses +1 (chapter rows disagree)"] = (d, "Genesis")
    d = json.loads(j); d["books"][3]["words"] += 1; defects["Numbers words +1 (vs independent recount)"] = (d, "Numbers")
    d = json.loads(j); d["books"][39]["chapters"] += 1; defects["Matthew chapters +1 (vs structure)"] = (d, "Matthew")
    d = json.loads(j); d["totals"]["verses"] += 1; defects["total verses +1 (vs locked figure)"] = (d, "")
    for name, (d, book) in defects.items():
        try:
            reconcile_stats(d, fig, rw, rc, sc)
        except SystemExit as e:
            if book and book not in str(e):
                print("REFUSED but did not name the book (selftest FAILS):", name, str(e)[:90])
                sys.exit(1)
            print("REFUSED as required:", name, "->", str(e)[:100])
            continue
        print("NOT REFUSED (selftest FAILS):", name)
        sys.exit(1)
    # 3ad fear-not: a statement read as a command, a named statement gone, and a broken sum must each refuse.
    base = measure_fear_not([{"book": "Isaiah", "chapter": 41, "verse": 10, "text": "Fear not, for I am with you."},
                             {"book": "Exodus", "chapter": 9, "verse": 30, "text": "you still do not fear our Father"},
                             {"book": "Ecclesiastes", "chapter": 8, "verse": 13, "text": "since they do not fear God."},
                             {"book": "Isaiah", "chapter": 63, "verse": 17, "text": "so that we do not fear you?"},
                             {"book": "Malachi", "chapter": 3, "verse": 5, "text": "and do not fear me"}])
    reconcile_fear_not(base)
    fd = {"unnamed statement ('they do not fear')": measure_fear_not([{"book": "Job", "chapter": 1, "verse": 1, "text": "they do not fear"}]),
          "named statement missing": dict(base, excluded_statements=base["excluded_statements"][1:]),
          "sum broken": dict(base, occurrences=base["occurrences"] + 1)}
    for name, f in fd.items():
        try:
            reconcile_fear_not(f)
        except SystemExit as e:
            print("REFUSED as required: fear-not", name, "->", str(e)[:90])
            continue
        print("NOT REFUSED (selftest FAILS): fear-not", name)
        sys.exit(1)
    print("selftest-stats: untouched passes; 4/4 altered copies + 3/3 fear-not defects refused")


# ---------------------------------------------------------------- unit 2hi: read the Bible in a year, balanced by words
PLAN_JSON = os.path.join(ROOT, "src/data/bible-reading-plan.json")
PLAN_CSV = os.path.join(ROOT, "public/data/bible-reading-plan.csv")
PLAN_DAYS = 365
PLAN_WPM = 200   # a stated ASSUMPTION, never a measured figure


def build_plan(chapters, days=PLAN_DAYS):
    """chapters: [(book, chapter, words)] in canon order. Cut at chapter boundaries into `days` non-empty runs, choosing the cuts
    that minimise the sum of squared distances of each day's words from the mean day (dynamic programme, exact, deterministic;
    a day may span at most MAXCH chapters). Returns [(lo, hi)] chapter-index slices per day."""
    MAXCH = 14
    n, total = len(chapters), sum(c[2] for c in chapters)
    cum = [0]
    for c in chapters:
        cum.append(cum[-1] + c[2])
    mean = total / days
    INF = float("inf")
    dp = [[INF] * (n + 1) for _ in range(days + 1)]
    back = [[0] * (n + 1) for _ in range(days + 1)]
    dp[0][0] = 0.0
    for k in range(1, days + 1):
        for i in range(k, n - (days - k) + 1):
            best, bj = INF, 0
            for j in range(max(k - 1, i - MAXCH), i):
                if dp[k - 1][j] == INF:
                    continue
                v = dp[k - 1][j] + (cum[i] - cum[j] - mean) ** 2
                if v < best:
                    best, bj = v, j
            dp[k][i], back[k][i] = best, bj
    if dp[days][n] == INF:
        raise SystemExit("gen-who-speaks: no plan fits the chapter limit")
    cuts, i = [], n
    for k in range(days, 0, -1):
        j = back[k][i]
        cuts.append((j, i))
        i = j
    return cuts[::-1]


def reconcile_plan(plan, canon_chapters, canon_words, days=PLAN_DAYS):
    """Refuse (SystemExit) unless the plan is a complete, ordered, exact cover of the locked canon. Pure, so selftest can tamper."""
    if len(plan) != days:
        raise SystemExit(f"gen-who-speaks: plan has {len(plan)} days, not {days}")
    flat = []
    for d in plan:
        if not d["chapters"]:
            raise SystemExit(f"gen-who-speaks: day {d['day']} has no chapters")
        if d["words"] != sum(c["words"] for c in d["chapters"]):
            raise SystemExit(f"gen-who-speaks: day {d['day']} words {d['words']} != sum of its chapters")
        flat += [(c["book"], c["chapter"]) for c in d["chapters"]]
    if sum(d["words"] for d in plan) != canon_words:
        raise SystemExit(f"gen-who-speaks: sum of days {sum(d['words'] for d in plan):,} != canon words {canon_words:,}")
    want = [(c[0], c[1]) for c in canon_chapters]
    if flat != want:
        raise SystemExit(f"gen-who-speaks: plan chapters are not every canon chapter exactly once in canon order ({len(flat)} vs {len(want)})")


def _passage(chs):
    """'Genesis 1-3' / 'Genesis 50; Exodus 1-2' for one day's chapters."""
    import itertools
    parts = []
    for book, grp in itertools.groupby(chs, key=lambda c: c["book"]):
        nums = [c["chapter"] for c in grp]
        parts.append(f"{book} {nums[0]}" + (f"-{nums[-1]}" if len(nums) > 1 else ""))
    return "; ".join(parts)


def measure_plan(stats_json):
    sd = json.loads(stats_json)
    order = {b["book"]: i for i, b in enumerate(sd["books"])}    # books[] is already in canon order
    chs = sorted(sd["chapters"], key=lambda c: (order[c["book"]], c["chapter"]))
    canon_words = sd["totals"]["words"]
    cuts = build_plan([(c["book"], c["chapter"], c["words"]) for c in chs])
    plan = []
    for k, (a, b) in enumerate(cuts, 1):
        grp = [{"book": c["book"], "chapter": c["chapter"], "words": c["words"]} for c in chs[a:b]]
        plan.append({"day": k, "words": sum(c["words"] for c in grp), "passage": _passage(grp), "chapters": grp})
    reconcile_plan(plan, [(c["book"], c["chapter"]) for c in chs], canon_words)
    ws = sorted(d["words"] for d in plan)
    data = {"edition": sd["edition"], "locked_commit": sd["locked_commit"], "days": PLAN_DAYS, "canon_words": canon_words,
            "assumed_wpm": PLAN_WPM,
            "stats": {"min_words": ws[0], "median_words": ws[len(ws) // 2], "max_words": ws[-1], "spread": ws[-1] - ws[0],
                      "mean_words": round(canon_words / PLAN_DAYS, 1),
                      "mean_words_rounded": round(canon_words / PLAN_DAYS), "mean_minutes_rounded": round(canon_words / PLAN_DAYS / PLAN_WPM)},
            "plan": plan}
    cb = io.StringIO()
    w = csv.writer(cb, lineterminator="\n")
    w.writerow(["day", "passage", "chapters", "words", f"minutes_at_{PLAN_WPM}_wpm", "read_urls"])
    for d in plan:
        w.writerow([d["day"], d["passage"], len(d["chapters"]), d["words"], ((d["words"] * 10 + PLAN_WPM // 2) // PLAN_WPM) / 10,
                    " ".join(f"{READ}{_slug(c['book'])}/{c['chapter']}/" for c in d["chapters"])])
    return json.dumps(data, indent="\t", ensure_ascii=False) + "\n", cb.getvalue()


def selftest_plan():
    """Failure path: every tampered plan MUST be refused. Exit 0 only if all are."""
    import copy
    sj = measure_stats()[0]
    pj, _c = measure_plan(sj)
    pd, sd = json.loads(pj), json.loads(sj)
    order = {b["book"]: i for i, b in enumerate(sd["books"])}
    chs = [(c["book"], c["chapter"]) for c in sorted(sd["chapters"], key=lambda c: (order[c["book"]], c["chapter"]))]
    cw = pd["canon_words"]
    reconcile_plan(pd["plan"], chs, cw)   # untouched must pass
    def drop():
        p = copy.deepcopy(pd["plan"]); p[10]["chapters"].pop(); return p
    def drop_fix_day():   # chapter removed AND its day total fixed up: only the canon-sum check can catch it
        p = copy.deepcopy(pd["plan"]); c = p[10]["chapters"].pop(); p[10]["words"] -= c["words"]; return p
    def alter_day():
        p = copy.deepcopy(pd["plan"]); p[200]["words"] += 1; return p
    def dup():
        p = copy.deepcopy(pd["plan"]); c0 = copy.deepcopy(p[50]["chapters"][0]); p[50]["chapters"].append(c0); p[50]["words"] += c0["words"]; return p
    def swap():
        p = copy.deepcopy(pd["plan"]); p[5]["chapters"], p[6]["chapters"] = p[6]["chapters"], p[5]["chapters"]
        for i in (5, 6): p[i]["words"] = sum(c["words"] for c in p[i]["chapters"])
        return p
    def short():
        p = copy.deepcopy(pd["plan"]); p.pop(); return p
    n = 0
    for name, fn in (("drop one chapter", drop), ("drop chapter + fix day total", drop_fix_day), ("alter one day sum", alter_day),
                     ("duplicate a chapter", dup), ("swap two days", swap), ("364 days", short)):
        try:
            reconcile_plan(fn(), chs, cw)
        except SystemExit as e:
            print("REFUSED as required:", name, "->", str(e)[:110])
            n += 1
            continue
        print("NOT REFUSED (selftest FAILS):", name)
        sys.exit(1)
    print(f"selftest-plan: untouched passes; {n}/6 tampered plans refused")


# ── 3co-1 (pmseoaeo 2026-11-13): /bible-trivia/ — count-based questions answered ONLY from the three measured,
# lock-reconciled JSONs above (by-the-numbers, who-speaks, names). No typed number: every answer carries the JSON
# path it came from, and reconcile_trivia() re-reads each path and refuses if any answer is not exactly its source.
# Speaker-voice and naming facts follow the same locked figures as their own pages. language-reach.json is NOT used:
# speaker estimates are not a count of the locked text.
TRIVIA_JSON = os.path.join(ROOT, "src/data/bible-trivia.json")
TRIVIA_CSV = os.path.join(ROOT, "public/data/bible-trivia.csv")
TRIVIA_MIN, TRIVIA_MAX = 60, 100


def _get(srcs, path):
    """srcs = {"stats": {...}, "who": {...}, "names": {...}}; path "stats:totals.books" / "who:rows[Genesis].father_words"."""
    name, _, rest = path.partition(":")
    cur = srcs[name]
    for part in re.findall(r"[^.\[\]]+|\[[^\]]+\]", rest):
        if part.startswith("["):
            key = part[1:-1]
            if isinstance(cur, list):
                if key.isdigit():
                    cur = cur[int(key)]
                else:
                    k, _, v = key.partition("=")
                    cur = next(x for x in cur if str(x.get(k)) == v)
            else:
                cur = cur[key]
        else:
            cur = cur[part]
    return cur


def _n(x):
    return f"{x:,}"


def measure_trivia(stats_json, who_json, names_json):
    st, wh, nm = json.loads(stats_json), json.loads(who_json), json.loads(names_json)
    srcs = {"stats": st, "who": wh, "names": nm}
    for d in (wh, nm):
        if d["locked_commit"] != st["locked_commit"]:
            sys.exit(f"trivia REFUSED: sources at different lock commits {d['locked_commit']} vs {st['locked_commit']}")
    items = []

    def add(cat, q, path, fmt=_n, read=None, answer=None):
        fig = _get(srcs, path)
        items.append({"category": cat, "q": q, "a": answer if answer is not None else fmt(fig), "figure": fig,
                      "shows": answer is None and fmt is _n,
                      "source": path, "read_url": read or "https://fathersheartbible.com/read/"})

    T = "Books, chapters and verses"
    add(T, "How many books are in the Bible?", "stats:totals.books")
    add(T, "How many books are in the Old Testament?", "stats:totals.ot.books")
    add(T, "How many books are in the New Testament?", "stats:totals.nt.books")
    add(T, "How many chapters are in the Bible?", "stats:totals.chapters")
    add(T, "How many chapters are in the Old Testament?", "stats:totals.ot.chapters")
    add(T, "How many chapters are in the New Testament?", "stats:totals.nt.chapters")
    # The online text has two verses the locked edition lacks (Numbers 29:40, Jonah 1:17), both Old Testament. Lead with
    # the text a reader opens today and name the counted edition. Set ONLINE_EXTRA to 0 once the lock includes them.
    ONLINE_EXTRA = 2
    online = lambda n: f"{_n(n + ONLINE_EXTRA)} online today ({_n(n)} in edition {st['edition']}, the text counted here)"
    add(T, "How many verses are in the Bible?", "stats:totals.verses", answer=online(st["totals"]["verses"]))
    add(T, "How many verses are in the Old Testament?", "stats:totals.ot.verses", answer=online(st["totals"]["ot"]["verses"]))
    add(T, "How many verses are in the New Testament?", "stats:totals.nt.verses")
    add(T, "How many words are in the Bible (Father's Heart Bible, English)?", "stats:totals.words")
    add(T, "How many words are in the Old Testament?", "stats:totals.ot.words")
    add(T, "How many words are in the New Testament?", "stats:totals.nt.words")
    dup = st["totals"]["verses"] - st["totals"]["distinct_verse_texts"]
    items.append({"category": T, "q": "How many verses repeat another verse word for word?", "a": _n(dup), "figure": dup,
                  "source": "stats:totals.verses - stats:totals.distinct_verse_texts", "read_url": "https://fathersheartbible.com/read/"})
    add(T, "In how many chapters does the verse numbering skip a number?", "stats:skipped_numbers", fmt=lambda v: _n(len(v)))
    items[-1]["figure"] = len(st["skipped_numbers"]); items[-1]["shows"] = True

    E = "Longest and shortest"
    ex = st["extremes"]
    c = ex["chapter_by_verses"]["longest"][0]
    add(E, "What is the longest chapter in the Bible?", "stats:extremes.chapter_by_verses.longest[0].verses",
        answer=f"{c['book']} {c['chapter']}", read=c["read_url"])
    add(E, f"How many verses are in {c['book']} {c['chapter']}?", "stats:extremes.chapter_by_verses.longest[0].verses", read=c["read_url"])
    add(E, f"How many words are in {c['book']} {c['chapter']}?", "stats:extremes.chapter_by_verses.longest[0].words", read=c["read_url"])
    c = ex["chapter_by_verses"]["shortest"][0]
    add(E, "What is the shortest chapter in the Bible?", "stats:extremes.chapter_by_verses.shortest[0].verses",
        answer=f"{c['book']} {c['chapter']}", read=c["read_url"])
    add(E, f"How many verses are in {c['book']} {c['chapter']}?", "stats:extremes.chapter_by_verses.shortest[0].verses", read=c["read_url"])
    add(E, f"How many words are in {c['book']} {c['chapter']}?", "stats:extremes.chapter_by_verses.shortest[0].words", read=c["read_url"])
    v = ex["verse_by_words"]["longest"][0]
    add(E, "Which verse is the longest in words?", "stats:extremes.verse_by_words.longest[0].words",
        answer=f"{v['book']} {v['chapter']}:{v['verse']}", read=v.get("read_url"))
    add(E, f"How many words are in {v['book']} {v['chapter']}:{v['verse']}?", "stats:extremes.verse_by_words.longest[0].words", read=v.get("read_url"))
    add(E, "How many words are in the shortest verses?", "stats:extremes.verse_by_words.shortest[0].words")
    for key, label in (("book_by_words", "in words"), ("book_by_verses", "in verses"), ("book_by_chapters", "in chapters")):
        b = ex[key]["longest"][0]
        add(E, f"Which book of the Bible is the longest {label}?", f"stats:extremes.{key}.longest[0].book", fmt=str,
            read=next(x["read_url"] for x in st["books"] if x["book"] == b["book"]))
    b = ex["book_by_words"]["shortest"][0]
    add(E, "Which book of the Bible is the shortest in words?", "stats:extremes.book_by_words.shortest[0].book", fmt=str,
        read=next(x["read_url"] for x in st["books"] if x["book"] == b["book"]))
    add(E, f"How many words are in {b['book']}?", "stats:extremes.book_by_words.shortest[0].words",
        read=next(x["read_url"] for x in st["books"] if x["book"] == b["book"]))
    ones = [x["book"] for x in ex["book_by_chapters"]["shortest"]]
    items.append({"category": E, "q": "How many books of the Bible have only one chapter?", "a": f"{len(ones)} ({', '.join(ones)})",
                  "figure": len(ones), "source": "stats:extremes.book_by_chapters.shortest", "read_url": "https://fathersheartbible.com/read/"})
    # middle chapter, by canon order (books[] is canon order)
    order = {x["book"]: i for i, x in enumerate(st["books"])}
    chs = sorted(st["chapters"], key=lambda r: (order[r["book"]], r["chapter"]))
    mid = chs[(len(chs) - 1) // 2] if len(chs) % 2 else None
    if mid:
        items.append({"category": E, "q": "What is the middle chapter of the Bible?", "a": f"{mid['book']} {mid['chapter']}",
                      "figure": (len(chs) + 1) // 2, "shows": False, "source": "stats:chapters (canon order, chapter (n+1)/2)", "read_url": mid["read_url"]})

    B = "Book by book"
    by_words = sorted(st["books"], key=lambda r: -r["words"])
    for r in by_words[:5]:
        i = st["books"].index(r)
        add(B, f"How many chapters are in {r['book']}?", f"stats:books[{i}].chapters", read=r["read_url"])
        add(B, f"How many verses are in {r['book']}?", f"stats:books[{i}].verses", read=r["read_url"])
    top5 = {r["book"] for r in by_words[:5]}
    for name in ("Genesis", "Matthew", "John", "Romans", "Revelation"):
        if name in top5:
            continue
        i = order[name]
        r = st["books"][i]
        add(B, f"How many chapters are in {name}?", f"stats:books[{i}].chapters", read=r["read_url"])
        add(B, f"How many verses are in {name}?", f"stats:books[{i}].verses", read=r["read_url"])

    F = "Fear not"
    fn = st["fear_not"]
    add(F, "How many times does the Bible say “fear not” or “do not be afraid” as a command?", "stats:fear_not.occurrences")
    add(F, "In how many verses does the Bible say “fear not” or “do not be afraid” as a command?", "stats:fear_not.verses")
    add(F, "In how many books does the Bible say “fear not” or “do not be afraid” as a command?", "stats:fear_not.books")
    for ph in fn["by_phrase"]:
        add(F, f"How many times is the exact phrase “{ph}” used?", f"stats:fear_not.by_phrase[{ph}]")

    W = "Who speaks"
    for who, label in (("father", "our Father"), ("son", "the Son"), ("spirit", "the Holy Spirit")):
        add(W, f"How many words does {label} speak in the Bible?", f"who:totals.{who}.words")
        add(W, f"In how many verses does {label} speak?", f"who:totals.{who}.verses")
        books = [r for r in wh["rows"] if r[f"{who}_verses"] > 0]
        items.append({"category": W, "q": f"In how many books does {label} speak?", "a": _n(len(books)), "figure": len(books),
                      "source": f"who:rows (count where {who}_verses > 0)", "read_url": "https://fathersheartbible.com/who-speaks-in-scripture/"})
        if who != "spirit":
            top = max(wh["rows"], key=lambda r: r[f"{who}_words"])
            add(W, f"In which book does {label} speak the most words?", f"who:rows[book={top['book']}].book", fmt=str, read=top["read_url"])
            add(W, f"How many words does {label} speak in {top['book']}?", f"who:rows[book={top['book']}].{who}_words", read=top["read_url"])

    N = "How our Father is named"
    add(N, "How many times is our Father named “Father” in the Bible (Father's Heart Bible)?", "names:totals.tokens")
    add(N, "How many verses name our Father?", "names:totals.verses_naming")
    add(N, "How many different ways is our Father named?", "names:totals.terms")
    add(N, "How many times does “Abba” appear?", "names:totals.abba")
    for t in nm["terms"][:6]:
        i = nm["terms"].index(t)
        add(N, f"How many times does the Bible say “{t['term']}”?", f"names:terms[{i}].count")
    add(N, "What is the most common way our Father is named?", "names:terms[0].term", fmt=str)
    for ep in list(nm["epithets"])[:4]:
        add(N, f"How many times does the word “{ep}” come right before “Father” (any determiner: our, the, your…)?", f"names:epithets[{ep}]")
    top = max(nm["books"], key=lambda r: r["tokens"])
    add(N, "Which book names our Father most often?", f"names:books[book={top['book']}].book", fmt=str, read=top["read_url"])
    add(N, f"How many times does {top['book']} name our Father?", f"names:books[book={top['book']}].tokens", read=top["read_url"])
    none = [r["book"] for r in nm["books"] if r["tokens"] == 0]
    items.append({"category": N, "q": "How many books never name our Father as “Father”?", "a": _n(len(none)) + (f" ({', '.join(none)})" if none else ""),
                  "figure": len(none), "source": "names:books (count where tokens == 0)", "read_url": "https://fathersheartbible.com/names-of-god-the-father/"})
    o = nm["overlay"][0]
    add(N, f"How many times does the text say “{o['term']}”?", "names:overlay[0].count")

    for k, it in enumerate(items, 1):
        it["n"] = k
    reconcile_trivia(items, srcs)
    data = {"edition": st["edition"], "locked_commit": st["locked_commit"],
            "measured_from": "src/data/bible-by-the-numbers.json, who-speaks.json, names-of-the-father.json (each reconciled to the lock)",
            "count": len(items), "items": items}
    cb = io.StringIO()
    w = csv.writer(cb, lineterminator="\n")
    w.writerow(["n", "category", "question", "answer", "figure", "source", "read_url"])
    for it in items:
        w.writerow([it["n"], it["category"], it["q"], it["a"], it["figure"], it["source"], it["read_url"]])
    return json.dumps(data, indent="\t", ensure_ascii=False) + "\n", cb.getvalue()


def reconcile_trivia(items, srcs):
    if not TRIVIA_MIN <= len(items) <= TRIVIA_MAX:
        sys.exit(f"trivia REFUSED: {len(items)} questions, need {TRIVIA_MIN}-{TRIVIA_MAX}")
    if len({it["q"] for it in items}) != len(items):
        sys.exit("trivia REFUSED: duplicate question")
    for it in items:
        src = it["source"]
        if src.startswith(("stats:totals.verses - ", "stats:chapters (", "who:rows (count", "names:books (count")):   # derived: re-derive
            if src.startswith("stats:totals.verses - "):
                want = srcs["stats"]["totals"]["verses"] - srcs["stats"]["totals"]["distinct_verse_texts"]
            elif src.startswith("stats:chapters (canon order"):
                want = (len(srcs["stats"]["chapters"]) + 1) // 2
            elif src.startswith("who:rows (count where "):
                f = src.split("where ")[1].split(" ")[0]
                want = sum(1 for r in srcs["who"]["rows"] if r[f] > 0)
            elif src.startswith("names:books (count where tokens == 0)"):
                want = sum(1 for r in srcs["names"]["books"] if r["tokens"] == 0)
            else:
                sys.exit(f"trivia REFUSED: unknown derived source {src!r}")
        else:
            want = _get(srcs, src)
            if src == "stats:skipped_numbers" or src == "stats:extremes.book_by_chapters.shortest":
                want = len(want)
        if it["figure"] != want:
            sys.exit(f"trivia REFUSED: Q{it.get('n')} {it['q']!r} figure {it['figure']!r} != source {src} = {want!r}")
        if it.get("shows", True) and isinstance(want, int) and not it["a"].startswith(_n(want)):
            sys.exit(f"trivia REFUSED: Q{it.get('n')} answer {it['a']!r} does not show {want}")


def selftest_trivia():
    """Failure path: a changed figure, answer or count MUST be refused."""
    import copy
    sj, wj, nj = measure_stats()[0], measure()[0], measure_names()[0]
    tj, _c = measure_trivia(sj, wj, nj)
    items = json.loads(tj)["items"]
    srcs = {"stats": json.loads(sj), "who": json.loads(wj), "names": json.loads(nj)}
    reconcile_trivia(items, srcs)
    def fig():
        i = copy.deepcopy(items); i[0]["figure"] += 1; return i
    def ans():
        i = copy.deepcopy(items); k = next(n for n, x in enumerate(i) if x.get("shows", True) and isinstance(x["figure"], int) and x["figure"] > 9)
        i[k]["a"] = "1"; return i
    def few():
        return copy.deepcopy(items)[:TRIVIA_MIN - 1]
    def dup():
        i = copy.deepcopy(items); i[1]["q"] = i[0]["q"]; return i
    def src():
        i = copy.deepcopy(items); i[3]["source"] = "stats:totals.books"; return i
    n = 0
    for name, fn in (("figure +1", fig), ("answer text wrong", ans), ("too few", few), ("duplicate q", dup), ("source swapped", src)):
        try:
            reconcile_trivia(fn(), srcs)
        except SystemExit as e:
            print("REFUSED as required:", name, "->", str(e)[:110]); n += 1; continue
        print("NOT REFUSED (selftest FAILS):", name); sys.exit(1)
    print(f"selftest-trivia: untouched passes ({len(items)} questions); {n}/5 tampered sets refused")


if __name__ == "__main__":
    if "--selftest-names" in sys.argv:
        selftest_names()
        sys.exit(0)
    if "--selftest-stats" in sys.argv:
        selftest_stats()
        sys.exit(0)
    if "--selftest-plan" in sys.argv:
        selftest_plan()
        sys.exit(0)
    if "--selftest-trivia" in sys.argv:
        selftest_trivia()
        sys.exit(0)
    nj, nt, nb = measure_names()[:3]
    sj, sb, sc_ = measure_stats()[:3]
    pj, pc = measure_plan(sj)
    j, c = measure()
    tj, tc = measure_trivia(sj, j, nj)
    if "--check" in sys.argv:
        ok = (open(JSON_OUT).read() == j and open(CSV_OUT).read() == c and open(NAMES_JSON).read() == nj
              and open(NAMES_CSV).read() == nt and open(NAMES_BOOK_CSV).read() == nb
              and open(STATS_JSON).read() == sj and open(STATS_BOOK_CSV).read() == sb and open(STATS_CHAPTER_CSV).read() == sc_
              and open(PLAN_JSON).read() == pj and open(PLAN_CSV).read() == pc
              and os.path.exists(TRIVIA_JSON) and open(TRIVIA_JSON).read() == tj and open(TRIVIA_CSV).read() == tc)
        print("who-speaks data " + ("current" if ok else "DRIFTED: rerun scripts/gen-who-speaks.py"))
        sys.exit(0 if ok else 1)
    open(JSON_OUT, "w").write(j)
    open(CSV_OUT, "w").write(c)
    open(NAMES_JSON, "w").write(nj)
    open(NAMES_CSV, "w").write(nt)
    open(NAMES_BOOK_CSV, "w").write(nb)
    open(STATS_JSON, "w").write(sj)
    open(STATS_BOOK_CSV, "w").write(sb)
    open(STATS_CHAPTER_CSV, "w").write(sc_)
    open(PLAN_JSON, "w").write(pj)
    open(PLAN_CSV, "w").write(pc)
    open(TRIVIA_JSON, "w").write(tj)
    open(TRIVIA_CSV, "w").write(tc)
    t = json.loads(j)["totals"]
    print("wrote", JSON_OUT, CSV_OUT, {k: v for k, v in t.items()})
