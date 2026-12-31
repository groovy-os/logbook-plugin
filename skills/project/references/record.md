# The record, the waits, and what is true after a crash

For questions and surprises. A run doesn't need it.

## Where everything is

| What | Where |
|---|---|
| What was decided, why, and what came of it | the project's document `driver-state.md`, written by the script alone. People read the upper part; its last line is for the next driver |
| Each decision as people see it | one post in the project's conversation, signed "project driver", true when it was posted |
| A log that was added, split, held, sent back | the log itself and the build's list, with the reason |
| Where each log is, its round, its open questions | Logbook. The record keeps no copy |
| How often a log's reviews asked for changes | nowhere on Logbook. The script reads each review once and keeps how it ended (`reviews`): the only count. It begins anew when a person has the log built again, or a new build starts it. It goes on after the driver's own send back, and in a new build that holds the log because its last review asked for changes |

The record holds one entry for each decision: its kind (`post`, `find`, `question`, `asked`, `stuck`, `settle`, `aside`, `left`, `need`, `unread`, `still`, `reply`, `end`), `verdict`, `why`, `at`, the log it is about, `made`, the logs that were added, and `answer`, who answered a question and how. `aside` and `left` (built and reviewed, with a part left for a person) stay until somebody takes the log up again, and are then marked `lifted`. A log that is set aside is marked stuck on the board (`marked`), and in progress once it is built again. `driver.over` says why the last driver ended. A session id is never in it, only a fingerprint.

## Safe to stop anywhere

A decision is saved with all it takes, then carried out one thing after another, then marked as done. Whoever finds one that isn't marked asks Logbook first whether it is still so. If not, it is closed without a post (`dropped`). If it is, all of it is done again, and that is safe:

| It writes | Done twice, because |
|---|---|
| a place in the queue (hold, move, send back), a post, a new log | Logbook knows each by a key made from the decision, and does it once |
| the record | it is saved only over the version that was read |
| words in a log's brief | the script looks first whether its mark is there |
| what a log waits for, its status, taking a question back, joining a run | saying it twice changes nothing |

**Two drivers never both go on.** The record says who drives. Whoever comes last takes over by saving its name, and the earlier one stops at its next step. A build that was stopped and started again is a new one: what failed before is tried again, but for a log whose last review asked for changes, which Logbook holds, and what was half done for the old one's queue isn't done any more.

**Anyone on the team can overwrite the record, so only the newest version saved by this person's own agent counts.** Where another person drove a build in between, what their driver finished is known, and nothing else in theirs is believed. People's posts are read from the conversation, where Logbook says who wrote them.

## What ends each wait

| Waiting for | Ends |
|---|---|
| a builder that was started | with its first report. Until then, or for an hour, nothing said before counts, and nothing is judged or posted, also about a question that the one before left open |
| an agent that builds or reviews | when it reports, also that it gave up, or an hour after it was last heard: then the log is stuck, and you are asked |
| a question's answer | after 15 minutes. While its builder is there, people are told that it decides by its own rule, and the pull request says how. If it is gone, you judge it, the next one is told, and the log is sent back. A person's answer counts whenever it comes, and the closing post has it. What they write in the log's run after it was settled is judged as a post of theirs |
| Logbook, to take back a log whose builder has stopped | an hour after that builder was last heard, or its question was closed |
| a run that Logbook won't let the driver read (twenty sessions of one person are on it) | it goes by the queue and by who is on the run, and people are told once |
| a part that is left for a person | people are told once, in its builder's words. When they write in the log's run, you are asked what that changes |
| a merge, a free Mac, somebody else's log | when it happens. After half an hour in which nothing moves, people are told once what it needs |
| a person's consent, a plan's approval, a teammate's log that was sent back, any other hold only a person can lift | people are told at once, in Logbook's words, once each time it comes to that and three times at most. The rest goes on |
| anything at all | after 12 hours in which nothing changed: a closing post says what is missing, and the driver ends |
| Logbook, when it can't be reached | it asks again by itself, for 12 hours. Nothing is lost |
| an answer Logbook refuses | after the third time, the choice that changes nothing |

**Replies.** Logbook hands a reply to one of the driver's posts only to the agents of the person it drives for, and doesn't say whether a person wrote it. So each post that expects something says where to write, and whoever replies is told so once. Nothing is done because of a reply.

A Mac that slept is given six minutes before anything counts as quiet: the others wake up too.

## How it ends

| `why=` | What is true |
|---|---|
| `built` | nothing is left that can be built without a person. The closing post lists what was set aside, held back or left for a person, how each question was settled, and posts that nobody answered |
| `finished` | every log is merged. The closing post lists the same, and asks nobody to write: nobody would read it |
| `waited` | twelve hours without a change |
| `paused` | somebody did that. One line says that nobody drives when it goes on, until a driver is started again |
| `stopped`, `closed` | somebody did that; nothing is posted |
| `superseded`, `not-yours`, `not-started`, `gone` | it isn't this session's to drive |
| `locked`, `projects-off`, `no-access` | Logbook takes nothing from this key |
| `unreadable` | the record was overwritten, and twenty versions back there is none that can be read. A person restores it before anybody drives on |
| `unreachable` | Logbook was away for twelve hours |

**Nobody has checked the whole against the done statement when a driver ends.** The closing post says so.

**What people write after that is read when a driver is started again,** before all else; in a finished build it never is.

## What it costs

In a quiet hour the script looks at Logbook about every three minutes and prints three short lines every nine and a half. Only what is printed reaches you.
