#!/usr/bin/env python3
"""Board <-> issues bookkeeping for 2weiX (board doctrine, 15 Dec 2026).

Board = the single bookkeeping surface. Issue bodies = the binding spec text.
This script syncs BOTH directions and needs GITHUB_PROJECT_TOKEN (classic, `project`
scope) for the board and a token with issue write for the bodies.

Commands:
  migrate-stories   push each story's STORIES.md section into its issue body (one-time;
                    needs GITHUB_ISSUES_TOKEN with issues:write until the board token
                    covers it). Run BEFORE STORIES.md retires.
  board-sync        read the board, compare with issue states/labels, fix columns and
                    fields: unlabeled new issues -> Inbox; story issues -> Triaged;
                    PR-linked or in-progress story -> Building; closed -> Done.
  board-truth       print the board state vs the issue state as a delta table.
"""
import json
import os
import re
import subprocess
import sys

USER = "2weiX"
PROJECT = 5
REPO = "2weiX/nflinventory"
STORIES = os.path.expanduser("~/nflinventory/docs/STORIES.md")


def cred(name, default=None):
    for line in open(os.path.expanduser("~/.hermes/.env")):
        line = line.strip()
        if line.startswith(name + "="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    return default


def creds_file_token():
    m = re.search(r"https://[^:@]+:([^@]+)@github\.com", open(os.path.expanduser("~/.git-credentials")).read())
    return m.group(1) if m else None


def gql(query, token):
    if not token:
        raise RuntimeError("no GitHub token passed to gql()")
    r = subprocess.run(["curl", "-s", "-H", f"Authorization: Bearer {token}",
                        "-H", "Content-Type: application/json",
                        "-d", json.dumps({"query": query}), "https://api.github.com/graphql"],
                       capture_output=True, text=True)
    d = json.loads(r.stdout)
    if d.get("errors") and not d.get("data"):
        raise RuntimeError(f"GraphQL: {d['errors'][0].get('message')}")
    return d["data"]


def board_state(token):
    q = ('query { user(login: "%s") { projectV2(number: %d) { items(first: 100) { nodes { id '
         'content { ... on Issue { number title state } ... on DraftIssue { title } } '
         'fieldValues(first: 10) { nodes { ... on ProjectV2ItemFieldSingleSelectValue { name '
         'field { ... on ProjectV2SingleSelectField { name } } } } } } } } } }' % (USER, PROJECT))
    proj = gql(q, token)["user"]["projectV2"]
    out = {}
    for it in proj["items"]["nodes"]:
        c = it.get("content") or {}
        if not c:
            continue
        status = ""
        for fv in it["fieldValues"]["nodes"]:
            if (fv.get("field") or {}).get("name") == "Status":
                status = fv.get("name", "")
        if c.get("number"):
            out[c["number"]] = {"item_id": it["id"], "status": status, "title": c.get("title", ""), "state": c.get("state")}
    return out


def desired_status(issue_number, title, state):
    """Column opinions the sync may ENFORCE. Everything else is curated by hand:
    a story sits in Triaged/Building/Next by judgement (spec, workload, priority),
    not by title pattern. Auto-forcing S* -> Next would undo that curation."""
    if state == "closed":
        return "Done"
    return None


def cmd_board_sync():
    """Board = the bookkeeping surface. Enforce ONLY the mechanical rules:
    new open issue -> Inbox (create the row), closed issue -> Done, open issue
    sitting in Done -> out of Done (to Inbox; human/agent re-triages). Never
    move curated columns (Triaged/Next/Building are judgement calls)."""
    token = cred("GITHUB_PROJECT_TOKEN") or creds_file_token()
    if not token or "FAKE" in token:
        sys.exit("GITHUB_PROJECT_TOKEN is missing or a placeholder.")
    board = board_state(token)
    issues = json.loads(subprocess.run(
        ["curl", "-s", f"https://api.github.com/repos/{REPO}/issues?state=all&per_page=100"],
        capture_output=True, text=True).stdout)
    changed = 0
    for i in issues:
        if "pull_request" in i:
            continue
        num = i["number"]
        if num not in board:
            if i["state"] == "open":
                changed += add_row(token, num)
            continue
        st, state = board[num]["status"], i["state"]
        if state == "closed" and st != "Done":
            changed += set_column(token, board[num]["item_id"], "Done", num)
        elif state == "open" and st == "Done":
            changed += set_column(token, board[num]["item_id"], "Inbox", num)
    print(f"{len(board)} board rows; {changed} column writes")
    return changed


def add_row(token, issue_num):
    """Add an issue as a board row (Inbox)."""
    q = f'mutation{{addProjectV2ItemById(input:{{projectId:"{PROJECT_ID}" contentId:"(iid:{issue_num})"}}){{item{{id}}}}}}'
    # contentId needs the issue NODE id, not a number: resolve via REST then GraphQL
    r = subprocess.run(["curl", "-s", f"https://api.github.com/repos/{REPO}/issues/{issue_num}",
                        "-H", f"Authorization: Bearer {token}"], capture_output=True, text=True)
    node_id = json.loads(r.stdout).get("node_id")
    q = f'mutation{{addProjectV2ItemById(input:{{projectId:"{PROJECT_ID}" contentId:"{node_id}"}}){{item{{id}}}}}}'
    d = _gql(q, token)
    ok = bool(d.get("data"))
    print(f"#{issue_num}: row added" if ok else f"#{issue_num}: row add FAILED {d.get('errors')}")
    return ok


def set_column(token, item_id, column, num):
    opt = {"Inbox": "f75ad846", "Triaged": "4a1f8ce4", "Next": "0836a085",
           "Building": "47fc9ee4", "Done": "98236657"}[column]
    q = (f'mutation{{updateProjectV2ItemFieldValue(input:{{projectId:"{PROJECT_ID}" itemId:"{item_id}" '
         f'fieldId:"{FIELD_ID}" value:{{singleSelectOptionId:"{opt}"}}}}){{projectV2Item{{id}}}}}}')
    d = _gql(q, token)
    ok = bool(d.get("data"))
    print(f"#{num}: -> {column}" if ok else f"#{num}: -> {column} FAILED")
    return ok


def _gql(query, token):
    r = subprocess.run(["curl", "-s", "-H", f"Authorization: Bearer {token}",
                        "-H", "Content-Type: application/json",
                        "-d", json.dumps({"query": query}), "https://api.github.com/graphql"],
                       capture_output=True, text=True)
    try:
        return json.loads(r.stdout)
    except Exception:
        return {"errors": [{"message": r.stdout[:200]}]}


PROJECT_ID = "PVT_kwHOAVGlk84BtBAP"
FIELD_ID = "PVTSSF_lAHOAVGlk84BtBAPzhrMaKM"


def cmd_board_truth():
    token = cred("GITHUB_PROJECT_TOKEN") or creds_file_token()
    if not token or "FAKE" in token:
        sys.exit("GITHUB_PROJECT_TOKEN is missing or a placeholder.")
    board = board_state(token)
    issues = json.loads(subprocess.run(
        ["curl", "-s", f"https://api.github.com/repos/{REPO}/issues?state=all&per_page=100"],
        capture_output=True, text=True).stdout)
    for i in issues:
        if "pull_request" in i:
            continue
        if i["number"] not in board:
            want = "Inbox" if i["state"] == "open" else "Done"
            print(f"#{i['number']:3} board=NOT-ON-BOARD want={want:8} {i['title'][:55]}  <-- ADD TO BOARD")
            continue
        b = board[i["number"]]
        want = desired_status(i["number"], i["title"], i["state"])
        flag = "" if (want is None or b["status"] == want) else "  <-- MISMATCH"
        shown = want if want is not None else "(curated)"
        print(f"#{i['number']:3} board={b['status']:10} want={shown:9} {i['title'][:55]}{flag}")


def cmd_migrate_stories():
    token = cred("GITHUB_ISSUES_TOKEN") or creds_file_token()
    if not token or "FAKE" in token:
        sys.exit("no issue-write token available (creds file holds a placeholder)")
    stories = open(STORIES).read()
    sections = {}
    for mm in re.finditer(r"^## (S\d+[a-z]?) · .*?(?=^## S\d+[a-z]? ·|^## Feature-request intake|^## External references|\Z)",
                          stories, re.M | re.S):
        sections[mm.group(1).split(" ")[0]] = mm.group(0).strip()
    issues = json.loads(subprocess.run(
        ["curl", "-s", "-u", token, f"https://api.github.com/repos/{REPO}/issues?state=all&per_page=100&labels=story"],
        capture_output=True, text=True).stdout)
    done = 0
    for i in issues:
        sm = re.match(r"^(S\d+[a-z]?)", i["title"])
        if not sm or sm.group(1) not in sections:
            continue
        body = (sections[sm.group(1)]
                + f"\n\n---\n*Binding spec: this issue body is the story's binding text (board doctrine, 15 Dec 2026). "
                  f"Source of record: issue #{i['number']} on the project board.*")
        r = subprocess.run(["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "-u", token, "-X", "PATCH",
                            "-H", "Accept: application/vnd.github+json",
                            "-d", json.dumps({"body": body}),
                            f"https://api.github.com/repos/{REPO}/issues/{i['number']}"],
                           capture_output=True, text=True)
        status = r.stdout.strip()
        print(f"#{i['number']} {sm.group(1)}: {status}")
        done += status == "200"
    print(f"{done} story bodies migrated")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    {"board-sync": cmd_board_sync, "board-truth": cmd_board_truth, "migrate-stories": cmd_migrate_stories}.get(cmd, lambda: print(__doc__))()
