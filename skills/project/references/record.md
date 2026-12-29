# The record, the waits, and what is true after a crash

For questions and surprises. A run doesn't need it.

## Where everything is

| What | Where |
|---|---|
| What was decided, why, and what came of it | the project's document `driver-state.md`, written by the script alone. People read the upper part; its last line is for the next driver |
| Each decision as people see it | one post in the project's conversation, signed "project driver" |
| A log that was added, split, held, sent back | the log itself and the build's list, with the reason |
| Where each log is, its round, its open questions | Logbook. The record keeps no second copy, so the two can't disagree |
| How often a log's reviews asked for changes | nowhere on Logbook. The script reads each review once, from Logbook's line about it and the step or verdict behind it, and keeps how it ended (`reviews`). That is the only count. It begins anew when a person or a driver has the log built again |

The record holds one entry for each decision: its kind (`post`, `find`, `question`, `stuck`, `settle`, `aside`, `left`, `need`, `still`, `reply`, `end`), `verdict`, `why`, `at`, the log it is about, and `made`, the logs that were added. `aside` and `left` (built and reviewed, with a part left for a person) stay until somebody takes the log up again, and are then marked `lifted`. A new version is saved only when something in it changed. `driver.over` says why the last driver ended. A session id is never in it, only a fingerprint.

## Safe to stop anywhere

1. A decision is saved with all it takes, before any of it is done.
2. It is carried out, one thing after another.
3. It is marked as done.

Whoever finds a decision that isn't marked does all of it again, and that is safe:

| It writes | Done twice, because |
|---|---|
| a place in the queue (hold, move, send back), a post, a new log | Logbook knows each by a key made from the decision, and does it once |
| the record | it is saved only over the version that was read |
| words in a log's brief | the script looks first whether its mark is there |
| what a log waits for, its status | the script looks first, and saying it twice changes nothing |
| taking a question back, joining a run | saying it twice changes nothing |

**Two drivers never both go on.** The record says who drives. Whoever comes last takes over by saving its name, and the earlier one stops at its next step. A build that was stopped and started again is a new one: what failed before is tried again, and what was half done for the old one's queue isn't done any more.

**Anyone on the team can overwrite the record, so only the newest version saved by this person's own agent counts.** Where another person drove a build in between, what their driver finished is known, and nothing else in theirs is believed. People's posts are read from the conversation, where Logbook says who wrote them.

## What ends each wait

| Waiting for | Ends |
|---|---|
| an agent that builds or reviews | when it reports, also that it gave up, or an hour after it was last heard: then the log is stuck, and you are asked |
| a question's answer | after 15 minutes you judge it, wherever its log is by then. If its builder is gone, the question is taken back, and the log is sent back |
| Logbook, to take back a log whose builder has stopped | an hour after that builder was last heard, or its question was closed. People are told at once, and the script sends it back then |
| a part that is left for a person | people are told once, at once, in its builder's words. It is waited for like a merge. When they write in the log's run, you are asked what that changes |
| a merge, a free Mac, somebody else's log | when it happens. After half an hour in which nothing moves, people are told once what it needs and from whom |
| a person's consent, a plan's approval, a teammate's log that was sent back, any other hold that only a person can lift | people are told at once, in Logbook's words, once each time it comes to that and three times at most. The rest goes on meanwhile |
| anything at all | after 12 hours in which nothing changed: a closing post says what is missing, and the driver ends |
| Logbook, when it can't be reached | it asks again by itself, and gives up after 12 hours. Nothing is lost |
| an answer Logbook refuses | after the third time, the choice that changes nothing |

**Replies.** When somebody replies to one of the driver's posts, Logbook hands that to the agents of the person it drives for, and to nobody else, and doesn't say whether a person wrote it. So each post that expects something says where to write, and whoever replies is told so once. Nothing is done because of a reply.

A Mac that slept is given six minutes before anything counts as quiet: the others on it wake up too.

## How it ends

| `why=` | What is true |
|---|---|
| `built` | nothing is left that can be built without a person. The closing post lists what was set aside and why, what is built with a part left for a person, what was assumed, and what was left out |
| `finished` | every log is merged, and the build is over. The closing post lists the same |
| `waited` | twelve hours without a change |
| `paused`, `stopped`, `closed` | somebody did that; nothing is posted |
| `superseded`, `not-yours`, `not-started`, `gone` | it isn't this session's to drive |
| `locked`, `projects-off`, `no-access` | Logbook takes nothing from this key |
| `unreadable` | the record was overwritten, and twenty versions back there is none that can be read. A person restores it before anybody drives on |
| `unreachable` | Logbook was away for twelve hours |

**Nobody has checked the whole against the done statement when a driver ends.** The closing post says so. Merging the project's branch is a person's.

## What it costs

In a quiet hour the script looks at Logbook about every three minutes and prints three short lines every nine and a half. In a busy one it prints each question once, with a line for every open log. Only what is printed reaches you.
