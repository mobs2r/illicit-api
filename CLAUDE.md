# Notes for AI sessions

Read `MAINTAINING.md` first. It covers the layout, the ledger and migration rules, and the test commands.

- **Branches:** work on `omerta`; Atlantis is `atlantis`. Never push to another branch without the owner asking.
- **Before pushing:** run `npm test`.
- **Changelog:** add a line to `CHANGELOG.md` under **Unreleased** for every user-visible change.
- **Matching code:** match the surrounding style in `server.js` and `index.html`. Keep comment density low and use plain words.
- **Commits:** do not put model names in commits or code.
- **Open items:** check the list in `MAINTAINING.md`. Close an item there when you finish it.
