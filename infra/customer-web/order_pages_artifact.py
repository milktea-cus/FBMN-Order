#!/usr/bin/env python3
"""Seal tested PWA bytes in main CI; consume only the exact successful producer."""
import argparse
import hashlib
import io
import json
import os
import re
import stat
import sys
import urllib.request
import urllib.error
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

from production_check import verify_package, NoRedirect
from package_pwa import MAX_FILE, MAX_FILES, MAX_TOTAL
from order_pages_policy import ROOT, PREFIX, REPO_ID, SHA, api, need, load_authorization

MAX_ARCHIVE = 110 * 1024 * 1024
UPLOAD_STEP = "Retain exactly the tested Customer PWA"

def sha256(data):
    return hashlib.sha256(data).hexdigest()

def file_name(name):
    return (isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_./%~-]+", name)
            and all(p not in ("", ".", "..") for p in name.split("/")))

def pack(directory, destination, env):
    prefix = verify_package(directory)
    sha = env.get("GITHUB_SHA", "")
    run = env.get("GITHUB_RUN_ID", "")
    attempt = env.get("GITHUB_RUN_ATTEMPT", "")
    need(SHA.fullmatch(sha) and run.isdecimal() and attempt.isdecimal()
         and int(run) > 0 and int(attempt) > 0
         and env.get("GITHUB_EVENT_NAME") == "push"
         and env.get("GITHUB_REF") == "refs/heads/main", "pages_pack_context")
    entries = {}
    for path in sorted(directory.rglob("*")):
        need(not path.is_symlink(), "pages_package_symlink")
        if path.is_file():
            name = path.relative_to(directory).as_posix()
            need(file_name(name) and 0 < path.stat().st_size <= MAX_FILE, "pages_package_file")
            entries[name] = path.read_bytes()
    need(0 < len(entries) <= MAX_FILES+8 and sum(map(len, entries.values())) <= MAX_TOTAL+1024*1024,
         "pages_package_size")
    receipt = {"sourceSha": sha, "runId": int(run), "attempt": int(attempt),
               "assetBase": prefix, "files": {name: sha256(data) for name, data in entries.items()}}
    with zipfile.ZipFile(destination, "x", compression=zipfile.ZIP_STORED) as z:
        z.writestr("receipt.json", json.dumps(receipt, sort_keys=True))
        for name, data in entries.items():
            z.writestr("pwa/" + name, data)
    need(destination.stat().st_size <= MAX_ARCHIVE, "pages_archive_size")

def producer_attempt(payload, run, sha):
    jobs = payload.get("jobs")
    need(isinstance(jobs, list) and payload.get("total_count") == len(jobs), "pages_ci_jobs")
    matches = [j for j in jobs if j.get("name") == "customer-web"]
    need(len(matches) == 1, "pages_ci_producer")
    job = matches[0]
    attempt = job.get("run_attempt")
    need(job.get("run_id") == run["id"] and job.get("head_sha") == sha
         and job.get("status") == "completed" and job.get("conclusion") == "success"
         and type(attempt) is int and 1 <= attempt <= run["run_attempt"]
         and sum(s.get("name") == UPLOAD_STEP and s.get("status") == "completed"
                 and s.get("conclusion") == "success" for s in job.get("steps", [])) == 1,
         "pages_ci_producer")
    return attempt

def read_response(response, limit):
    with response:
        data = response.read(limit + 1)
        need(len(data) <= limit, "pages_download_size")
        return data

def download_zip(artifact, token):
    need(bool(token), "pages_github_token")
    url = "https://api.github.com/" + PREFIX + "/actions/artifacts/" + str(artifact["id"]) + "/zip"
    opener = urllib.request.build_opener(NoRedirect())
    request = urllib.request.Request(url, headers={"Authorization": "Bearer " + token,
                                     "Accept": "application/vnd.github+json"})
    try:
        response = opener.open(request, timeout=30)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        need(response.status == 302, "pages_artifact_redirect")
        location = response.headers.get("Location", "")
    u = urlsplit(location)
    need(u.scheme == "https" and bool(u.hostname) and not u.username and not u.password
         and u.port is None, "pages_artifact_location")
    # Never forward the GitHub credential to signed storage.
    response = opener.open(urllib.request.Request(location), timeout=180)
    data = read_response(response, MAX_ARCHIVE)
    need("sha256:" + sha256(data) == artifact["digest"], "pages_artifact_digest")
    return data

def safe_entry(info, limit):
    need(not info.is_dir() and not stat.S_ISLNK(info.external_attr >> 16)
         and not (info.flag_bits & 1) and 0 < info.file_size <= limit, "pages_zip_entry")

def unpack(data, destination, sha, run_id, attempt):
    with zipfile.ZipFile(io.BytesIO(data)) as outer:
        need(outer.namelist() == ["fbmn-pwa.zip"], "pages_outer_zip")
        safe_entry(outer.getinfo("fbmn-pwa.zip"), MAX_ARCHIVE)
        inner = outer.read("fbmn-pwa.zip")
    with zipfile.ZipFile(io.BytesIO(inner)) as z:
        names = z.namelist()
        need(len(names) == len(set(names)) and len(names) <= MAX_FILES+9
             and "receipt.json" in names, "pages_inner_zip")
        safe_entry(z.getinfo("receipt.json"), 256*1024)
        receipt = json.loads(z.read("receipt.json"))
        need(receipt.get("sourceSha") == sha and receipt.get("runId") == run_id
             and receipt.get("attempt") == attempt, "pages_receipt_source")
        entries = receipt.get("files")
        need(isinstance(entries, dict) and entries
             and set(names) == {"receipt.json", *("pwa/"+name for name in entries)}
             and all(file_name(name) for name in entries), "pages_receipt_files")
        total = 0
        destination.mkdir(parents=True, exist_ok=False)
        for name, digest in entries.items():
            item = z.getinfo("pwa/" + name)
            safe_entry(item, MAX_FILE)
            total += item.file_size
            need(total <= MAX_TOTAL+1024*1024, "pages_receipt_size")
            body = z.read(item)
            need(sha256(body) == digest, "pages_receipt_digest")
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as out:
                out.write(body)
    need(verify_package(destination) == receipt.get("assetBase"), "pages_receipt_version")
    return receipt["assetBase"]

def retrieve(proof, destination, env, get=api, downloader=download_zip):
    sha, run_id = proof["sourceSha"], proof["mainCiRun"]
    run = get(PREFIX + "/actions/runs/" + str(run_id))
    need(run.get("id") == run_id and run.get("head_sha") == sha
         and run.get("head_branch") == "main" and run.get("path") == ".github/workflows/ci.yml"
         and run.get("event") == "push" and run.get("status") == "completed"
         and run.get("conclusion") == "success" and run.get("repository", {}).get("id") == REPO_ID
         and run.get("head_repository", {}).get("id") == REPO_ID
         and type(run.get("run_attempt")) is int, "pages_artifact_run")
    attempt = producer_attempt(get(PREFIX + "/actions/runs/" + str(run_id) +
                                  "/jobs?filter=latest&per_page=100"), run, sha)
    payload = get(PREFIX + "/actions/runs/" + str(run_id) + "/artifacts?per_page=100")
    artifacts = payload.get("artifacts")
    need(isinstance(artifacts, list) and len(artifacts) == payload.get("total_count"),
         "pages_artifact_list")
    matches = [a for a in artifacts if a.get("name") == f"fbmn-pwa-{sha}-{attempt}"]
    need(len(matches) == 1, "pages_artifact_missing")
    a = matches[0]
    need(type(a.get("id")) is int and a["id"] > 0 and a.get("expired") is False
         and type(a.get("size_in_bytes")) is int and 0 < a["size_in_bytes"] <= MAX_ARCHIVE
         and re.fullmatch(r"sha256:[a-f0-9]{64}", a.get("digest") or ""), "pages_artifact_metadata")
    base = unpack(downloader(a, env.get("GH_TOKEN", "")), destination, sha, run_id, attempt)
    print(f"Verified exact PWA artifact {a['id']}, CI run {run_id}, attempt {attempt}: {base}")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("pack", "retrieve"))
    args = parser.parse_args()
    try:
        temp = Path(os.environ["RUNNER_TEMP"])
        if args.mode == "pack":
            pack(ROOT / "apps/mobile/build/pwa", temp / "fbmn-pwa.zip", os.environ)
        else:
            retrieve(load_authorization(), temp / "fbmn-pwa", os.environ)
    except Exception as exc:
        code = str(exc)
        print("FBMN PWA artifact refused: " + (code if re.fullmatch(r"pages_[a-z_]+", code) else "verification_failed"), file=sys.stderr)
        sys.exit(1)
