#!/usr/bin/env bash
# README screenshots (docs/*.png) from invented demo data only. Run from the repo root: bash scripts/docs-shots.sh <outdir> [--no-build]
# Builds a demo folder with git projects and fake Claude transcripts (.claude/skills/update-screenshots/scripts/demo.ts),
# then shoots each view through scripts/screenshot.ts, whose temp home and temp user profile keep real data out.
set -eu
OUT=${1:?usage: docs-shots.sh <outdir> [--no-build]}
BUILD=${2:-}
mkdir -p "$OUT"
ROOT=$(pwd -W 2>/dev/null || pwd)
DEMO=C:/Users/Public/kedalion-demo
[ -e "$DEMO" ] && [ ! -e "$DEMO/.kedalion-demo" ] && { echo "$DEMO exists and is not ours"; exit 1; }
mkdir -p "$DEMO" && touch "$DEMO/.kedalion-demo"
trap 'for i in 1 2 3 4 5; do rm -rf "$DEMO" 2>/dev/null && break; sleep 1; done' EXIT
bun .claude/skills/update-screenshots/scripts/demo.ts setup "$DEMO" "$ROOT"
P="$DEMO/projects"
DAY='const day=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10);const L=(...l)=>l.join("\n");'
PREP="$DAY"'
for (const n of ["atlas-api","orbit-web","ledger-cli"]) await rpc("agents.projects.add",{path:"'"$P"'/"+n});
const it=(kind,x,y,w,h,config={})=>({id:kind,kind,config,x,y,w,h});
await rpc("dashboard.layouts.save",{state:{active:"default",layouts:[{id:"default",name:"Daily",items:[
 it("clock",0,0,3,8,{timeZone:"Europe/Lisbon"}),
 it("countdowns",3,0,5,8,{items:L(day(3)+" | Release 2.4",day(9)+" | Team demo",day(32)+" | New year")}),
 it("links",0,8,3,8,{items:L("Bun docs | https://bun.sh/docs","MDN Web Docs | https://developer.mozilla.org","TypeScript handbook | https://www.typescriptlang.org/docs/")}),
 it("notes",8,0,4,8,{text:L("Release 2.4 checklist","- update the changelog","- run the smoke tests","- tag and publish")}),
 it("url-health",3,8,5,8,{urls:L("GitHub | https://github.com","Bun | https://bun.sh","MDN | https://developer.mozilla.org")}),
 it("exchange-rate",8,8,4,8,{base:"EUR",quote:"USD"}),
]}]}});'
SQL="$DEMO/projects.sql"
i=0
for n in atlas-api orbit-web ledger-cli; do echo "insert into projects (id, path, name, position) values ('$n', '$P/$n', '$n', $i)" >> "$SQL"; i=$((i+1)); done
echo "insert into projects (id, path, name, position) values ('kedalion', '$DEMO/kedalion', 'kedalion', 3)" >> "$SQL"
SHOT="bun scripts/screenshot.ts --sql $SQL --out $OUT --themes ink --profile $DEMO/agents-home --prep"
CLICK='const wait=ms=>new Promise(r=>setTimeout(r,ms));const click=t=>{const e=[...document.querySelectorAll("*")].filter(x=>x.children.length<3&&x.textContent.trim()===t).pop();e?.click();return wait(1500)};'
$SHOT "$PREP" --views dashboard --wait 12000 $BUILD
$SHOT "$PREP" --views agents --wait 5000 --no-build --eval "$CLICK"'(async()=>{await click("Add rate limiting to the public API");await wait(2000)})()'
mkdir -p "$OUT/traj"
bun scripts/screenshot.ts --sql "$SQL" --out "$OUT/traj" --themes ink --profile "$DEMO/agents-home" --prep "$PREP" --views agents --wait 5000 --no-build --eval "$CLICK"'(async()=>{await click("Add rate limiting to the public API");await click("Trajectory");await wait(3000)})()'
mkdir -p "$OUT/usage"
bun scripts/screenshot.ts --sql "$SQL" --out "$OUT/usage" --themes ink --profile "$DEMO/agents-home" --prep "$PREP" --views agents --wait 5000 --no-build --eval "$CLICK"'(async()=>{await click("Add rate limiting to the public API");await click("Trajectory");[...document.querySelectorAll("*")].filter(x=>x.children.length<3&&x.textContent.trim()==="Usage"&&x.getBoundingClientRect().top<40)[0]?.click();await wait(3000)})()'
$SHOT "$PREP" --views explorer --wait 4000 --no-build --eval "$CLICK"'(async()=>{await click("src");await click("server.ts");await click("README.md");await wait(2000)})()'
$SHOT "$PREP" --views settings --wait 3000 --no-build --eval "$CLICK"'(async()=>{await click("Appearance");await wait(1500)})()'
rm -rf "$DEMO/agents-home/.kedalion" 2>/dev/null || true
ls -l "$OUT"
