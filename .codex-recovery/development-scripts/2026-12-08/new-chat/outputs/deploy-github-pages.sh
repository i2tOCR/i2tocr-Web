#!/bin/bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "$0")" && pwd)
projects_dir=${PROJECTS_DIR:-"$HOME/Documents/Projects"}
ocr_repo=${I2TOCR_REPO:-bardouei/i2tocr-Web}
portfolio_repo=${PORTFOLIO_REPO:-bardouei/bardouei.space}
export GH_HOST=github.com
export GH_PAGER=cat

fail() { printf '%s\n' "$*" >&2; exit 1; }

need() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command: $1"
}

validate_repo_name() {
  [[ $1 =~ ^bardouei/[a-zA-Z0-9._-]+$ ]] || fail "Use a repository in the bardouei account: $1"
}

with_git() {
  git -c credential.helper= -c 'credential.https://github.com.helper=!gh auth git-credential' "$@"
}

check_identity() {
  git -C "$1" -c user.useConfigOnly=true var GIT_AUTHOR_IDENT >/dev/null 2>&1 ||
    fail "Git author is missing in $1. Set git config user.name and git config user.email, then run again."
}

check_main() {
  local directory=$1 branch
  branch=$(git -C "$directory" symbolic-ref --quiet --short HEAD) ||
    fail "Check out main in $directory before deploying."
  [[ $branch == main ]] || fail "Current branch in $directory is $branch. Check out main before deploying."
  if git -C "$directory" rev-parse --verify HEAD >/dev/null 2>&1; then
    [[ -z $(git -C "$directory" status --porcelain --untracked-files=normal) ]] ||
      fail "Commit or set aside your local changes in $directory, then run again."
  fi
  check_identity "$directory"
}

authenticate() {
  local account
  account=$(gh api user --jq .login 2>/dev/null) || {
    gh auth login --hostname github.com --web --git-protocol https --scopes repo,workflow
    account=$(gh api user --jq .login)
  }
  if [[ $account != bardouei ]]; then
    gh auth switch --hostname github.com --user bardouei ||
      fail 'Sign in as bardouei with: gh auth login --hostname github.com --web --git-protocol https --scopes repo,workflow'
    account=$(gh api user --jq .login)
  fi
  [[ $account == bardouei ]] || fail "Expected GitHub account bardouei, got $account."
  if ! gh auth status --hostname github.com --active 2>&1 | grep -Eq "Token scopes:.*[' ]workflow[' ,]"; then
    gh auth refresh --hostname github.com --scopes workflow
  fi
}

ensure_private_repo() {
  local repo=$1 visibility err="$temp_dir/gh-error"
  if ! visibility=$(gh api "repos/$repo" --jq .private 2>"$err"); then
    if ! grep -Fq 'HTTP 404' "$err"; then
      cat "$err" >&2
      fail "Could not inspect $repo."
    fi
    gh repo create "$repo" --private
    visibility=$(gh api "repos/$repo" --jq .private)
  fi
  [[ $visibility == true ]] || fail "Repository $repo is public. Choose a private repository; nothing was pushed to $repo."
}

install_ocr() {
  local directory=$1 patch="$script_dir/i2tocr-Web-ci-cd.patch"
  local previous="$script_dir/i2tocr-Web.patch"
  if git -C "$directory" apply --reverse --check "$patch" 2>/dev/null; then
    return
  fi
  if git -C "$directory" apply --check --index "$patch" 2>/dev/null; then
    git -C "$directory" apply --index "$patch"
  elif [[ -f $previous ]] && git -C "$directory" apply --reverse --check "$previous" 2>/dev/null; then
    git -C "$directory" apply --index --include='.github/workflows/pages.yml' "$patch"
  else
    fail "The I2TOCR patch does not match $directory. Inspect the local changes before applying it."
  fi
  git -C "$directory" diff --cached --check
  git -C "$directory" commit -m 'Prepare I2TOCR Web for GitHub Pages deployment'
}

install_portfolio() {
  local directory=$1 asset
  for asset in .github/workflows/pages.yml scripts/check_site.py; do
    unzip -p "$script_dir/bardouei.space-ci-cd.zip" "$asset" >"$temp_dir/${asset##*/}"
    [[ -s $temp_dir/${asset##*/} ]] || fail "Missing portfolio file in archive: $asset"
    if [[ -e $directory/$asset ]] && ! cmp -s "$directory/$asset" "$temp_dir/${asset##*/}"; then
      fail "Local file already differs: $directory/$asset"
    fi
  done
  for asset in .github/workflows/pages.yml scripts/check_site.py; do
    mkdir -p "$directory/${asset%/*}"
    if [[ ! -e $directory/$asset ]]; then
      cp "$temp_dir/${asset##*/}" "$directory/$asset"
    fi
  done
  python3 "$directory/scripts/check_site.py"
  git -C "$directory" add -- .dockerignore Dockerfile README.md compose.yaml public .github/workflows/pages.yml scripts/check_site.py
  git -C "$directory" diff --cached --check
  if ! git -C "$directory" diff --cached --quiet; then
    git -C "$directory" commit -m 'Publish portfolio with GitHub Actions'
  fi
}

push_main() {
  local directory=$1 repo=$2 url="https://github.com/$2.git" heads default_branch
  heads=$(with_git -C "$directory" ls-remote --heads "$url")
  if [[ -n $heads ]]; then
    default_branch=$(gh api "repos/$repo" --jq .default_branch)
    [[ $default_branch == main ]] || fail "$repo uses '$default_branch' as its default branch. Review before publishing."
    with_git -C "$directory" fetch --no-tags "$url" refs/heads/main
    git -C "$directory" merge-base --is-ancestor FETCH_HEAD HEAD ||
      fail "$repo has changes outside your local history. Merge or rebase them before deploying."
  fi
  with_git -C "$directory" push "$url" HEAD:refs/heads/main
}

enable_pages() {
  local repo=$1 mode err="$temp_dir/pages-error"
  if mode=$(gh api "repos/$repo/pages" --jq .build_type 2>"$err"); then
    if [[ $mode != workflow ]]; then
      gh api --method PUT "repos/$repo/pages" -f build_type=workflow --silent || return 1
    fi
  else
    if ! grep -Fq 'HTTP 404' "$err"; then
      cat "$err" >&2
      return 1
    fi
    gh api --method POST "repos/$repo/pages" -f build_type=workflow --silent || return 1
  fi
}

start_deploy() {
  local repo=$1 sha=$2 attempts previous_id run_id
  printf '\nEnabling GitHub Pages for %s\n' "$repo"
  if ! enable_pages "$repo"; then
    printf '%s\n' "Code is on GitHub. Pages deployment was blocked for $repo. Check GitHub Pro and the Pages settings." >&2
    return 1
  fi
  for ((attempts=0; attempts<20; attempts++)); do
    if gh workflow view pages.yml --repo "$repo" --ref main --yaml >/dev/null 2>&1; then break; fi
    sleep 3
  done
  previous_id=$(gh run list --repo "$repo" --workflow pages.yml --branch main --event workflow_dispatch \
    --commit "$sha" --limit 1 --json databaseId --jq '.[0].databaseId // 0') || return 1
  gh workflow run pages.yml --ref main --repo "$repo" || return 1
  for ((attempts=0; attempts<24; attempts++)); do
    run_id=$(gh run list --repo "$repo" --workflow pages.yml --branch main --event workflow_dispatch \
      --commit "$sha" --limit 10 --json databaseId --jq "map(select(.databaseId > $previous_id)) | .[0].databaseId // empty") || return 1
    if [[ -n $run_id ]]; then
      gh run watch "$run_id" --repo "$repo" --exit-status --compact || return 1
      printf 'Published: '
      gh api "repos/$repo/pages" --jq .html_url || return 1
      return
    fi
    sleep 5
  done
  printf 'GitHub accepted the workflow. Check https://github.com/%s/actions for the result.\n' "$repo" >&2
  return 1
}

forward_domain() {
  local zone=bardouei.space target="https://github.com/$portfolio_repo"
  local nameservers ns customer_id token prompt payload endpoint response
  need curl
  need dig
  need gh
  need python3
  [[ $(gh api "repos/$portfolio_repo" --jq .private) == true ]] ||
    fail "Sign in to GitHub first and check that $portfolio_repo exists and is private."
  nameservers=$(dig +short +time=3 +tries=2 NS "$zone")
  [[ -n $nameservers ]] || fail "No public nameservers found for $zone. Check the DNS before forwarding."
  while IFS= read -r ns; do
    case "$ns" in
      *.domaincontrol.com.) ;;
      *) fail "$zone is not using standard GoDaddy nameservers. Configure forwarding at the active DNS provider or verify the zone before switching nameservers." ;;
    esac
  done <<< "$nameservers"
  printf '%s will redirect to %s. Visitors need access to the private repository.\n' "$zone" "$target"
  read -r -p 'Apply permanent redirect? [y/N] ' prompt
  case "$prompt" in y|Y|yes|YES) ;; *) return 0 ;; esac
  read -r -p 'GoDaddy Customer ID or numeric shopper ID: ' customer_id
  read -r -s -p 'GoDaddy Personal Access Token: ' token
  printf '\n'
  [[ -n $token ]] || fail 'A GoDaddy Personal Access Token is required.'
  if [[ $customer_id =~ ^[0-9]+$ ]]; then
    response=$(printf 'Authorization: Bearer %s\n' "$token" | curl --fail --silent --show-error --max-time 25 \
      --header @- --header 'Accept: application/json' \
      "https://api.godaddy.com/v1/shoppers/$customer_id?includes=customerId")
    customer_id=$(printf '%s' "$response" | python3 -c 'import json, sys; print(json.load(sys.stdin)["customerId"])')
  fi
  [[ $customer_id =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ]] ||
    fail 'GoDaddy customer ID must resolve to a UUID.'
  endpoint="https://api.godaddy.com/v2/customers/$customer_id/domains/forwards/$zone"
  payload=$(printf '{"fqdn":"%s","type":"REDIRECT_PERMANENT","url":"%s"}' "$zone" "$target")
  printf 'Authorization: Bearer %s\n' "$token" | curl --fail --silent --show-error --max-time 25 \
    --request PUT --header @- --header 'Content-Type: application/json' --data "$payload" "$endpoint"
  response=$(printf 'Authorization: Bearer %s\n' "$token" | curl --fail --silent --show-error --max-time 25 \
    --header @- --header 'Accept: application/json' "$endpoint")
  unset token
  printf '%s' "$response" | python3 -c '
import json, sys
rule = json.load(sys.stdin)
if rule.get("url") != sys.argv[1] or rule.get("type") != "REDIRECT_PERMANENT":
    sys.exit("GoDaddy did not return the expected redirect rule.")
print("Saved redirect:", rule["url"])
' "$target"
  printf 'Verify the public HTTP response after DNS updates: curl -I https://%s/\n' "$zone"
}

deploy() {
  local ocr_dir="$projects_dir/i2tocr-Web" portfolio_dir="$projects_dir/bardouei.space"
  local ocr_sha portfolio_sha deployment_failed=0
  for required in git gh unzip python3; do need "$required"; done
  [[ -f $script_dir/i2tocr-Web-ci-cd.patch && -f $script_dir/bardouei.space-ci-cd.zip ]] ||
    fail 'Extract the deployment kit first and run the script alongside its patch and portfolio ZIP.'
  [[ $(git -C "$ocr_dir" rev-parse --is-inside-work-tree 2>/dev/null) == true ]] ||
    fail "Missing i2tocr-Web checkout: $ocr_dir"
  [[ -f $portfolio_dir/public/index.html ]] || fail "Missing portfolio site: $portfolio_dir/public/index.html"
  check_main "$ocr_dir"
  if [[ ! -e $portfolio_dir/.git ]]; then git init -b main "$portfolio_dir"; fi
  check_main "$portfolio_dir"
  temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/bardouei-deploy.XXXXXXXX")
  trap 'rm -rf -- "$temp_dir"' EXIT
  authenticate
  ensure_private_repo "$ocr_repo"
  ensure_private_repo "$portfolio_repo"

  install_ocr "$ocr_dir"
  install_portfolio "$portfolio_dir"
  push_main "$ocr_dir" "$ocr_repo"
  push_main "$portfolio_dir" "$portfolio_repo"
  ocr_sha=$(git -C "$ocr_dir" rev-parse HEAD)
  portfolio_sha=$(git -C "$portfolio_dir" rev-parse HEAD)

  start_deploy "$ocr_repo" "$ocr_sha" || deployment_failed=1
  start_deploy "$portfolio_repo" "$portfolio_sha" || deployment_failed=1
  return "$deployment_failed"
}

validate_repo_name "$ocr_repo"
validate_repo_name "$portfolio_repo"
[[ $(printf '%s' "$ocr_repo" | tr '[:upper:]' '[:lower:]') != $(printf '%s' "$portfolio_repo" | tr '[:upper:]' '[:lower:]') ]] || fail 'Use different repositories for the two projects.'
case "${1:-deploy}" in
  deploy) deploy ;;
  redirect) forward_domain ;;
  *) fail 'Usage: bash deploy-github-pages.sh [deploy|redirect]' ;;
esac
