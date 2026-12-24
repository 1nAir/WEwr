"""Validate on a staging copy and publish only files owned by this run."""

import argparse
from bisect import bisect_right
import calendar
import gzip
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
from datetime import date, datetime, timezone, timedelta

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from src.research_archive import read, dump, observe_published
from src.storage import Storage

SCHEMAS = {
    "latest_orderbook.json": ("data",),
    "latest_profitability.json": ("data",),
    "latest_companies.json": ("summary", "by_items", "by_countries"),
    "latest_trades.json.gz": ("summary", "items", "periods"),
}
HISTORY = (
    "history_orderbook.json",
    "history_trades.json",
    "history_profitability.json",
    "history_companies.json",
    "signal_history.json.gz",
    "forecast_log.json.gz",
)
COMPANY = {
    "latest_companies.json",
    "history_companies.json",
    "company_owner_cache.json.gz",
}
MARKET = (
    set(SCHEMAS)
    | set(HISTORY)
    | {
        "known_players.json",
        "market_leaderboards.json",
        "daily_trade_totals.json",
        "trade_rolling_48h.json.gz",
    }
) - COMPANY


def retained_company_labels(before, data):
    """Replay the two company cleanups using only the original global series and new tail."""
    # The last saved value can only be confirmed as a dip once a new neighbor
    # arrives. Never trust rewritten historical values to justify a deletion.
    previous = before["labels"]
    metrics = {
        key: list(before["global"][key])
        for key in ("companies", "pp_hr")
        if isinstance(before.get("global", {}).get(key), list)
        and len(before["global"][key]) == len(previous)
    }
    history = {"labels": list(previous), "global": metrics}
    Storage.clean_companies_history(history)
    tail = bisect_right(data["labels"], previous[-1])
    new_labels = data["labels"][tail:]
    if new_labels:
        history["labels"].extend(new_labels)
        for key, series in metrics.items():
            values = data.get("global", {}).get(key)
            series.extend(
                values[tail:] if isinstance(values, list) else [None] * len(new_labels)
            )
        Storage.clean_companies_history(history)
    return history["labels"]


def validate(name, data, before=None):
    if name in SCHEMAS:
        if not all(isinstance(data.get(k), dict) and data[k] for k in SCHEMAS[name]):
            raise ValueError(f"{name}: missing or empty section")
        if data.get("timestamp", 0) <= 0 or data["timestamp"] < (before or {}).get(
            "timestamp", 0
        ):
            raise ValueError(f"{name}: timestamp regression")
        if name == "latest_companies.json":
            for k in ("total_companies", "total_pp_hr"):
                n = data["summary"].get(k)
                if type(n) not in (int, float) or n < 0:
                    raise ValueError(f"{name}: bad {k}")
        if name == "latest_trades.json.gz" and (
            not isinstance(data.get("raw_trades"), list)
            or not data["raw_trades"]
            and data["summary"].get("total_market_tx") != 0
        ):
            raise ValueError("Incomplete transactions")
        return
    labels = data["labels"]
    if (
        not labels
        or not data.get("items")
        or any(x >= y for x, y in zip(labels, labels[1:]))
    ):
        raise ValueError(f"{name}: invalid timeline")
    for row in [
        *data["items"].values(),
        *data.get("countries", {}).values(),
        data.get("global", {}),
        data.get("battles", {}),
    ]:
        if any(len(v) != len(labels) for v in row.values() if isinstance(v, list)):
            raise ValueError(f"{name}: misaligned series")
    if before:
        prev = before["labels"]
        raw = 180 if name.endswith(".gz") else 35
        start = labels[-1] - raw * 86400
        missing = {t for t in prev if t > start}.difference(labels)
        if missing and name == "history_companies.json":
            missing.intersection_update(retained_company_labels(before, data))
        if (
            labels[-1] < prev[-1]
            or labels[0] > max(prev[0], labels[-1] - 180 * 86400) + 21600
            or missing
            or not before["items"].keys() <= data["items"].keys()
        ):
            raise ValueError(f"{name}: lost history")


def restore(source, dest, job):
    dest.mkdir(exist_ok=True, parents=True)
    for name in (
        MARKET
        | COMPANY
        | {"daily_trader_stats", "daily_trader_stats.json", "latest_trades.json"}
    ):
        path = source / name
        if path.is_dir():
            for f in path.glob("*.json*"):
                read(f)
            shutil.copytree(path, dest / name, dirs_exist_ok=True)
        elif path.exists():
            if name in SCHEMAS or name in HISTORY:
                validate(name, read(path))
            shutil.copyfile(path, dest / name)
    if job == "market":
        manifest = source / "research_daily/manifest.json"
        if manifest.exists():
            index = read(manifest)
            yesterday = datetime.now(timezone.utc).date() - timedelta(days=1)
            paths = ["manifest.json"] + [
                k
                for k, v in index["files"].items()
                if v["location"] == "hot" and v["day"] >= yesterday.isoformat()
            ]
            for key in paths:
                target = dest / "research_daily" / key
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(manifest.parent / key, target)
            if os.getenv("GITHUB_ACTIONS") == "true":
                meta = read(source.parent / "public/data/meta.json", {})
                stamps = meta.get("timestamps", {})
                observe_published(
                    dest,
                    stamps.get("analytics"),
                    stamps.get("companies"),
                    int(datetime.now(timezone.utc).timestamp()),
                )


def stage(src, dest, job):
    owned = MARKET if job == "market" else COMPANY
    paths = [Path(k) for k in owned if (src / k).is_file()]
    for name in owned.intersection(set(SCHEMAS) | set(HISTORY)):
        validate(
            name,
            read(src / name),
            read(dest / name) if (dest / name).exists() else None,
        )
    remove = []
    if job == "market":
        daily = Path("daily_trader_stats")
        for f in (src / daily).glob("*"):
            if f.name == "meta.json" or f.name.endswith(".json.gz"):
                read(f)
                paths.append(daily / f.name)
        archive = daily / "archive.json.gz"
        old = read(dest / archive, {})
        new = read(src / archive, {})
        remove = [
            f
            for f in (dest / daily).glob("????-??-??.json.gz")
            if not (src / daily / f.name).exists()
        ]
        if remove and (
            new.get("days_count", 0) < old.get("days_count", 0) + len(remove)
            or any(f.name[:10] not in new.get("archived_days", []) for f in remove)
        ):
            raise ValueError("Unconfirmed daily rotation")
        manifest = Path("research_daily/manifest.json")
        if (src / manifest).exists():
            index = read(src / manifest)
            paths.append(manifest)
            for f in (src / manifest.parent).glob("*/*.json.gz"):
                key = f.relative_to(src / manifest.parent).as_posix()
                if (
                    key.split("/")[0] not in ("l2", "trades", "traces")
                    or hashlib.sha256(f.read_bytes()).hexdigest()
                    != index["files"][key]["sha256"]
                ):
                    raise ValueError("Invalid research file")
                paths.append(f.relative_to(src))
    for rel in paths:
        if (src / rel).stat().st_size >= 100_000_000:
            raise ValueError(f"Oversized file {rel}")
    for rel in paths:
        (dest / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src / rel, dest / rel)
    for f in remove:
        f.unlink()


def rotate(root, today, days, upload, *, traces_hot_days=180):
    if traces_hot_days < 1:
        raise ValueError("TRACES_HOT_DAYS must be positive")
    path = root / "manifest.json"
    if not path.exists():
        return
    index = read(path)
    months = {}
    for k, d in index["files"].items():
        if d["kind"] not in ("l2", "trades", "traces") or d["location"] != "hot":
            continue
        month = d["day"][:7]
        y, m = map(int, month.split("-"))
        is_trace = d["kind"] == "traces"
        window = traces_hot_days if is_trace else max(30, days)
        if date(y, m, calendar.monthrange(y, m)[1]) < today - timedelta(days=window):
            months.setdefault(("traces-" if is_trace else "") + month, []).append(k)
    for month, paths in months.items():
        tag = "research-archive-" + month
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / (tag + ".tar.gz")
            with (
                target.open("wb") as stream,
                gzip.GzipFile(fileobj=stream, mode="wb", mtime=0) as gz,
            ):
                with tarfile.open(fileobj=gz, mode="w|") as tar:
                    for key in sorted(paths):
                        body = (root / key).read_bytes()
                        if (
                            hashlib.sha256(body).hexdigest()
                            != index["files"][key]["sha256"]
                        ):
                            raise ValueError("Corrupt archive")
                        info = tarfile.TarInfo(key)
                        info.size = len(body)
                        tar.addfile(info, io.BytesIO(body))
            digest = hashlib.sha256(target.read_bytes()).hexdigest()
            if target.stat().st_size >= 2**31 or upload(tag, target) != digest:
                raise ValueError("Remote archive mismatch")
            for key in paths:
                index["files"][key].update(
                    location="release",
                    release_tag=tag,
                    asset_name=target.name,
                    asset_sha256=digest,
                    asset_bytes=target.stat().st_size,
                )
            dump(path, index)
            for key in paths:
                (root / key).unlink()


def upload_asset(tag, path):
    args = ["gh", "release"]
    if subprocess.run(args + ["view", tag], stdout=subprocess.DEVNULL).returncode:
        subprocess.run(
            args
            + [
                "create",
                tag,
                "--latest=false",
                "--title",
                tag,
                "--notes",
                "Market archives",
            ],
            check=True,
        )
    names = subprocess.check_output(
        args + ["view", tag, "--json", "assets", "--jq", ".assets[].name"], text=True
    )
    if path.name not in names.splitlines():
        subprocess.run(args + ["upload", tag, str(path)], check=True)
    remote = path.with_suffix(".verified")
    subprocess.run(
        args + ["download", tag, "-p", path.name, "-O", str(remote)], check=True
    )
    return hashlib.sha256(remote.read_bytes()).hexdigest()


def git(*args):
    return subprocess.check_output(
        ["git", "-C", "data_branch", *args], text=True
    ).strip()


def valid_usual(cell):
    """Hourly windows of one item: their number and 12 pairs of first crossings."""
    def count(v):
        return type(v) is int and v >= 0
    if not isinstance(cell, dict) or not count(cell.get("n")):
        return False
    if not cell["n"]:
        return "t" not in cell
    rows = cell.get("t")
    return (isinstance(rows, list) and len(rows) == 12 and
            all(isinstance(r, list) and len(r) == 2 and all(map(count, r)) and sum(r) <= cell["n"] for r in rows))


def validate_exports(root):
    summary = read(root / "summary.json")
    if (root / "summary.json").stat().st_size > 20000:
        raise ValueError("Oversized watchlist summary")
    stamp = summary["timestamps"]["analytics"]
    codes = set(summary["items"])
    if not stamp or len(codes) != 23 or not isinstance(read(root / "analytics_results.json")["events"], list):
        raise ValueError("Incomplete market export")
    for key, schema in (("summary", 2), ("analytics_history", 2), ("analytics_which_way", 1),
                        ("watchlist_history", 1), ("signal_performance", 1)):
        data = read(root / (key + ".json"))
        if (data["schema_version"] != schema or data["snapshot_ts"] != stamp
                or data["model_version"] != summary["model_version"]):
            raise ValueError("Inconsistent snapshot " + key)
        if key == "analytics_which_way":
            groups = sum(data["groups"].values(), [])
            if set(groups) != codes or len(groups) != len(codes) or len(data["thresholds"]) != 12:
                raise ValueError("Invalid item groups or thresholds")
            # A missing item is fine: its last quote may be unusable for a moment.
            mids = data.get("latest_mid", {})
            if (not isinstance(mids, dict) or not set(mids) <= codes or
                    any(type(m) not in (int, float) or not 0 < m < float("inf") for m in mids.values())):
                raise ValueError("Invalid latest prices")
            for period in ("7d", "30d", "all"):
                items = data["periods"][period]["items"]
                if set(items) != codes:
                    raise ValueError("Incomplete results")
                for item in items.values():
                    for h in ("6h","24h"):
                        if "usual" in item[h] and not valid_usual(item[h]["usual"]):
                            raise ValueError("Invalid usual counts")
                        for side in ("bull","bear"):
                            for strength in ("regular","strong"):
                                cell = item[h][side][strength]
                                n, pending, missing = cell["c"]
                                rows = cell.get("t", [])
                                if (min(n,pending,missing)<0 or len(rows)!=(12 if n else 0) or
                                        any(not (0<=later<=w and a>=0 and w+a<=n) for w,a,later in rows)):
                                    raise ValueError("Invalid result counts")
            continue
        if set(data["items"]) != codes:
            raise ValueError("Incomplete " + key)
        if key.endswith("_history"):
            times = data["labels"]
            fields = ["mid","s6","t6","s24","t24"] + (["bp"] if key=="watchlist_history" else [])
            if (times[-1]!=stamp or any(len(it[f])!=len(times) for it in data["items"].values() for f in fields)
                    or any(not 0<i<len(times) for i in data["gaps"])):
                raise ValueError("Misaligned " + key)
        if key=="signal_performance" and (data["threshold_tenths"] != 5 or
                any(len(row)!=15 for it in data["items"].values() for h in ("6h","24h") for row in it[h])):
            raise ValueError("Invalid signal records")


def sync_revisions(root, keep=4):
    summary_path = root / "summary.json"
    if not summary_path.is_file():
        return
    stamp = read(summary_path).get("snapshot_ts")
    if not isinstance(stamp, int) or isinstance(stamp, bool) or stamp <= 0:
        return
    rev_dir = root / "rev"
    for name in ("signal_performance", "watchlist_history"):
        src_file = root / f"{name}.json"
        if not src_file.is_file():
            continue
        rev_dir.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src_file, rev_dir / f"{name}_{stamp}.json")
        prefix = f"{name}_"
        entries = []
        for f in rev_dir.glob(f"{prefix}*.json"):
            suffix = f.stem[len(prefix):]
            if suffix.isdigit():
                entries.append((int(suffix), f))
        entries.sort(key=lambda pair: pair[0], reverse=True)
        for _, old_file in entries[keep:]:
            old_file.unlink()


def sync_site(src, dest):
    """Vercel deploys the data branch, so it always holds the whole site from main."""
    for old in dest.iterdir():
        if old.is_dir() and old.name != "data":
            shutil.rmtree(old)
        elif old.is_file():
            old.unlink()
    shutil.copytree(src, dest, dirs_exist_ok=True)
    shutil.copyfile(src.parent / "vercel.json", dest.parent / "vercel.json")


def publish(job):
    dest = Path("data_branch/data_store")
    for attempt in range(3):
        base = git("rev-parse", "HEAD")
        validate_exports(Path("public/data"))
        stage(Path("data_store"), dest, job)
        sync_site(Path("public"), Path("data_branch/public"))
        sync_revisions(Path("data_branch/public/data"))
        git("add", "--sparse", "-A", "--", "data_store", "public", "vercel.json")
        if not git("diff", "--cached", "--name-only"):
            return
        files = git(
            "ls-files", "--stage", "--", "data_store", "public"
        ).splitlines()
        # A sparse checkout omits older research files. Count the full index.
        sizes = subprocess.check_output(
            ["git", "-C", "data_branch", "cat-file", "--batch-check=%(objectsize)"],
            input="".join(line.split()[1] + "\n" for line in files),
            text=True,
        )
        lengths = list(map(int, sizes.splitlines()))
        if max(lengths, default=0) >= 100_000_000:
            raise ValueError("Data file exceeds 100 MB")
        if sum(lengths) > 350_000_000:
            print(
                "::warning::Data tree exceeds 350 MB. Check configured research retention."
            )
        git("commit", "-m", "chore: update " + job + " data")
        git("fetch", "--depth=1", "origin", "data")
        remote = git("rev-parse", "FETCH_HEAD")
        if remote == base:
            try:
                git("push", "origin", "HEAD:refs/heads/data")
                return
            except subprocess.CalledProcessError:
                git("fetch", "--depth=1", "origin", "data")
                remote = git("rev-parse", "FETCH_HEAD")
        # Never merge overlapping producer writes or a rotation from stale state.
        changed = git(
            "diff", "--name-only", base, remote, "--", "data_store"
        ).splitlines()
        ours = MARKET if job == "market" else COMPANY
        if attempt == 2 or any(
            Path(k).name in ours
            or (
                job == "market"
                and Path(k).parts[1] in ("research_daily", "daily_trader_stats")
            )
            for k in changed
        ):
            raise RuntimeError(
                "Concurrent write to owned paths. Retry from clean checkout"
            )
        git("checkout", "--detach", remote)
        for k in changed:
            f = Path("data_branch") / k
            if f.is_file():
                Path(k).parent.mkdir(exist_ok=True, parents=True)
                shutil.copyfile(f, k)
        subprocess.run([sys.executable, "main.py", "--task", "build"], check=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["restore", "publish", "rotate"])
    p.add_argument("job", choices=["market", "companies"], nargs="?")
    args = p.parse_args()
    if args.action == "restore":
        restore(Path("data_branch/data_store"), Path("data_store"), args.job)
    elif args.action == "publish":
        publish(args.job)
    elif os.getenv("ENABLE_RESEARCH_RELEASES") == "true":
        rotate(
            Path("data_branch/data_store/research_daily"),
            datetime.now(timezone.utc).date(),
            int(os.getenv("HOT_DAYS") or 30),
            upload_asset,
            traces_hot_days=int(os.getenv("TRACES_HOT_DAYS") or 180),
        )
