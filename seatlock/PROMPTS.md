# PROMPTS.md

> Fill this in **as you work**, in your own words. The reviewers read it to see whether you catch the AI's mistakes.
> Delete this note and the examples' placeholders. Only write things that really happened to you.

## Entry template
**Prompt:** what you asked
**What the AI got wrong / what I had to fix:** the concrete bug or weak spot
**How I found it:** test, log, reading the code, a failed concurrency run...
**What I did:** the change, and the commit hash

## Things worth checking in your own session (verify, then log what you actually find)
- Does the AI check capacity in JS, then insert? (read-then-write race: the thing G1 forbids)
- Does it use `now()` vs `clock_timestamp()` after waiting on a lock? Which one did you pick and why?
- Does the confirm retry path return the *stored* response or re-run the logic?
- Is ownership checked before the idempotency-key lookup?
- Does a failed transaction leave anything behind (idempotency row, status change)?
