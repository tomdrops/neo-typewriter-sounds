# Typewriter Sound Packs

Drop `.spillypack` archives (or unpacked pack folders) into NEO using the helper script:

```bash
node scripts/add-sound-pack.js path/to/MyPack.spillypack
```

Optional flags:

- `--id <slug>` — custom folder/id slug under `sounds/`
- `--name "<Display Name>"` — override the display name from `name.txt` or the archive filename
- `--mechanism mechanical|electric` — override the mechanism in `credit.json`
- `--gain <number>` — linear playback gain multiplier (default `1`)
- `--remove <slug>` — remove an installed pack and update `sounds/packs.json`

Extracted packs are stored in `sounds/<slug>/` and indexed in `sounds/packs.json`.
When `sounds/packs.json` is empty, NEO provides a synthesized preview sound set when Typewriter Sounds are enabled in Options.
