# Working notes (deleted before each push to main)

Tip before this run: `6d299c0`. Working branch: the existing one; `main` is fast-forwarded at the end of each part.

## Done

## In progress
- Part A: quick start at the top of the README, `start.bat`, launchers set NODE_USE_SYSTEM_CA=1.

## Next
- Part B: local games linked to a main host (sync).
- Part C: authorship rewrite on main, PR descriptions, delete the working branch.

## Decisions
- Part A: the server opens the browser itself when the launcher asks (PODIUM_OPEN=1), so the Windows
  launcher needs no background loop. `start.command` keeps its own loop (it is known to work).
- `start.bat` is stored with CRLF line endings and marked `-text` in `.gitattributes`.
