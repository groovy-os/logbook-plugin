# Asking well

The person's time is the scarce thing. Every question costs them a decision; a question the
code could have answered costs them that and their trust. The aim is enough input for a good
first build, in two or three short rounds.

## The rules

1. **Read before asking.** Never ask what the map, the code, the repo's docs, the board or
   the person's own words (`said`) can answer. If you catch yourself asking "does X exist?"
   or "how does Y work today?", stop and look. If they already told you, it is settled.
2. **Ask decisions, not facts.** Scope, behaviour at the edges, who may do what, what is out
   of scope, what done looks like, which repo ships first.
3. **Every question is a choice with a recommendation.** Two to four options, the
   recommended one first and marked "(Recommended)", each option a few words. The question
   text ends with a one-line reason for the recommendation, grounded in what you read
   ("…the invite flow already limits this to admins").
4. **Rounds of at most four.** Group related decisions in one round. Ask the decisions that
   shape the others first (who and what data before states and copy).
5. **One question, one decision.** No "and also…". No compound questions.
6. **Plain words.** The person may not be a developer. "Who can download invoices?", not
   "What RBAC scope gates the invoice GET?".
7. **Agreeing is one keystroke.** If the person picks the recommendation every time, the
   spec must still be good. If it would not be, the recommendation is wrong.
8. **"Other" is always possible.** The question tool lets the person type their own answer;
   take it as given, and ask one follow-up only if it contradicts something already settled.
9. **Stop when the checklist is clear, not when the questions run out.** No round exists to
   reach a count.

## The opener is different, on purpose

The session's opening (SKILL.md, step 1) breaks rules 2 and 3 (decisions only, each with a
recommendation), and that is deliberate:

- **"What kind of session is this?"** is the one question with no recommendation. Only the
  person knows what they came to do; a recommended answer would be a guess dressed as advice.
- **The invitation is open.** It asks for as much as they like, in their own words, because a
  paragraph about who it is for and what worries them settles more checklist items than a
  round of choices. Long, messy answers are welcome.
- **At most one open follow-up**, and only when the answer was a sentence or less.

After that, every question follows the rules above.

## A good question

> **Who can download invoices?** Invoices show the last card digits and the billing
> address, and the billing page already limits plan changes to owners and admins.
>
> 1. Owners and admins (Recommended)
> 2. Every member of the account
> 3. Owners only

Why it is good: it is a decision only a person can make; the recommendation is grounded in
the code (the billing page's existing rule) and comes with its reason; agreeing is one key.

> **Create invoices for past payments too?** A backfill needs every past payment from
> Stripe and a numbering rule for old ones; nothing in the feature needs history.
>
> 1. Only new payments (Recommended)
> 2. Backfill the last 12 months

## Bad questions

> **Where is billing handled in the code?**

A fact. The map's `billing` node names the files. Look it up.

> **Does the app already store payments?**

A fact. Read the schema.

> **Can you tell me more about how invoices should work?**

Open-ended. It hands the person the work of writing the spec. Break it into the two or three
decisions it hides, each with a recommendation.

> **Should invoices be downloadable by owners, or by everyone?**

No recommendation and no reason. The person has to work out the trade-off you already know.
Add "Owners and admins (Recommended)" and the line about card digits.

> **Who can download invoices, and should we email them too?**

Two decisions in one. Split them, and ask the second only if the code does not settle it.

## After each round

Save the draft, then show the readiness list, one line per item (see SKILL.md, step 4), and
say in one line what the next round is about or that the list is clear and you are moving to
the draft.
