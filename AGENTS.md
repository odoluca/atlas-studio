# Notes for AI agents

- **Making or changing a map?** Use the command line, `node scripts/atlas.mjs`, on `.atlas` files. Do not write
  the JSON by hand: terrain is binary and roads form a graph. Read [docs/atlas-format.md](docs/atlas-format.md)
  first; it has the coordinates (x east, y south, metres), a recipe and every command.
- **Changing the app itself?** It is plain ES modules with no build step. `npm test` runs the tests, `npm run check`
  checks syntax, and `python scripts/bump.py X.Y.Z` sets the version before a release (it also stamps the `?v=`
  on every module import, including the command line's). Pushing to `main` publishes the live site.
