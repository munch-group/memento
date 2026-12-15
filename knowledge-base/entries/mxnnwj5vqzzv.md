Your side, once per tag:

1. Push the tag: git push origin ssot-phase-0d
2. On your laptop, keep a separate checkout that ongoing work never touches:
cd ~/phasic
git fetch --tags
git worktree add ../phasic-play ssot-phase-0d
cd ../phasic-play
pixi install
pixi run install-dev
   The checkout has its own pixi environment. Run your notebooks and scripts with pixi run from there. install-dev rewrites pyproject.toml and pixi.lock; that's harmless in this checkout.
3. When the next phase lands, move the playground to its tag:
git fetch --tags
git -C ../phasic-play checkout ssot-phase-1
pixi run install-dev