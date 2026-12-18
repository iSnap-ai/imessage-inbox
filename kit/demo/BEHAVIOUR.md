# Demo mode: data and behaviour

Demo mode (`INBOX_MODE=demo`, the default) runs a fictional iSnap inside the
server process. It makes no network call and needs no key. Every version of
this inbox loads the same data from `fixtures.json` and follows the rules
below, so the shared UI and the conformance suite see the same inbox.

The reference implementation is `lib/backend/demo/` in the reference
repository (`seed.ts` loads the file, `backend.ts` and `simulator.ts` behave
as described here). Where this file and the reference code differ, the code
wins: report the difference.

Rule ids (D-1, D-2, …) can be cited from code and issues.

## 1. Loading `fixtures.json`

**D-1. Relative times.** A time in the file is one of:

| Form | Meaning |
| - | - |
| `null` | no time |
| `{"ago": m}` / `{"in": m}` | `m` minutes before or after the base time (fractions allowed) |
| `{"ago_s": s}` | `s` seconds before the base time |
| `{"next_local_hour": h, "time_zone": z}` | the next whole hour `h:00` in zone `z`: start at the first whole UTC hour at or after the base time and step one hour at a time |

The base time is the moment the demo (re)starts, except for the times under
`lines[].health`, `lines[].score_history`, `webhooks` and
`participants_joined_at`, which count from each API call. Every resolved time
is written as UTC with milliseconds (`2026-12-01T10:00:00.000Z`).

**D-2. Ids.** Draw a fresh id for every line, chat, message and file when the
demo starts, in iSnap's format: the prefix (`line_`, `chat_`, `msg_`, `att_`,
`evt_`, `rxn_`) and 25 characters from
`ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789`. A `trace_id` is
32 lowercase hex characters. `ref` values in the file are symbolic names, never
sent to the browser. Ids need not match across versions: tests look things up
by handle.

**D-3. Lines** (`lines[]`). Every field except `ref`, `health`, `limits`,
`used`, `timezone`, `config`, `report`, `score_history` and
`new_chat_outbound_number` is the iSnap line as `GET /v1/lines/my` returns it
(`created_at`, `cancel_at` and `pending_variant.effective_at` are relative
times). The other fields drive the line's health, quota, config, report and
score history answers (section 3).

**D-4. Chats** (`chats[]`). `line` names a line by `ref`. `members` lists the
group members, or the one contact. `last_message_at` is the newest
`created_at` of the chat's messages. `health` times are relative.

**D-5. Messages** (`chats[].messages[]`). A message holds only what differs
from these defaults:

| Field | Default |
| - | - |
| `line_id`, `chat_id` | the chat's |
| `kind` | `message` |
| `service` | `iMessage` |
| `status` | `delivered` inbound, `read` outbound |
| `from` | inbound: the chat's `contact_handle`; outbound: the chat's `outbound_number`, else the line's `phone_number` |
| `to` | the other side of `from` |
| `queued_at` | `created_at` outbound, `null` inbound |
| `sent_at` | `created_at` when outbound and `sent`, `delivered` or `read` |
| `delivered_at` | `created_at` when inbound, or `delivered` or `read` |
| `read_at` | one minute after `created_at` when outbound and `read` |
| `channel` | `auto` |
| `origin` (demo only) | `api` |
| every other field of iSnap's message | `null`, `false` or `[]` |

`reply_to` names an earlier message by `ref`. `attachments` lists files by
`ref`; each becomes `{id, content_type, filename, size_bytes, duration_ms:
null}`. `reactions` are iSnap reaction objects with relative `created_at`.

**D-6. Files** (`files[]`). `path` is relative to this folder. `size_bytes` is
the file's length. A file starts `ready`, with `uploaded_at` = `created_at`
and no warnings. Received files can be downloaded until `expires_at`.

**D-7. Other data.** `contacts` (a `night` contact's sends are held for quiet
hours), `attention` (`line` by `ref`), `quiet_hours`, `quota`,
`activity_curve`, `participants_joined_at`, `fleet`, `api_status`, `webhooks`
(with each subscription's failed `deliveries`), `replies` and `boot` are used
as described below.

## 2. Boot

**D-8.** When the demo starts (and after every reset) the backend sends the
steps of `boot.steps` through the same event pipeline as real events, in
order:

1. `message.received` for every inbound message of a group chat and the
   newest inbound message of each 1:1 chat, oldest first, with `chat_id`,
   `contact_name` (the sender's `contacts[].name`, or `null`) and
   `received_at` (= the message's `created_at`).
2. `message.read` for the newest inbound message of each chat not in
   `boot.unread_chats` (its `read_at` set to its `created_at`), with
   `chat_id`. The chats in `unread_chats` stay unread.
3. `message.sent` with `origin: "device"` and `chat_id` for
   `boot.device_message`: a message typed on the line's own device (section
   4, device copies).
4. `binding.released` for `boot.released_chat` (`reason: "inactivity"`,
   `released_at` = now).

Then the event source reports "opened" (which runs a reconcile) and "live".

**D-9. Envelope.** Every demo event is iSnap's six-field envelope, serialized
as JSON exactly as a webhook or the event stream delivers it:
`{event_id: "evt_…", event_type, api_version: "v1", created_at: <now>,
trace_id, data}`. `data` always carries `metadata` (the message's metadata,
or `null`) and `line_metadata` (the line's metadata, or `null`).

**D-10. Adversarial delivery.** About 5% of events are delivered a second
time with the same `event_id`, 300 ms later (scaled by `DEMO_SPEED`). The
pipeline must apply each `event_id` once.

## 3. Read answers

**D-11. Lines.** `listLines` returns the lines whose status is `active` or
`reserved`. `getLine` returns `null` for a shared or test line. Unknown line
ids are 404 `not_found`.

**D-12. Health** (`GET /api/lines/{id}/health`): `{kind: "not_exposed"}`,
`{kind: "rental", state}`, or the BYOD shape built from `health` plus
`daily_quota_remaining` = `limits.total` − `used.total`.

**D-13. Quota.** Each meter is `{used, limit, frees_at, warning}` from `used`
and `limits` (`new`, `known`, `total` as `messages`, `hourly`, `minute`).
`frees_at` is now + `quota.frees_in_s` of that meter when `used` ≥ `limit`,
else `null`. `warning` is `used` ≥ `limit` × `quota.warning_ratio`. `replies`
has `frees_at: null`. `priority`, `cold_contacts` and `warming` come from
`quota`.

**D-14. Config, report, score.** Config is the line's `config` plus its
`timezone` and the shared `activity_curve`. The report is `{score:
health_score.score or null, …report}`. The score history has one point per
entry of `score_history`, the last at now and each earlier one a day before.

**D-15. Queue** (`GET /api/lines/{id}/queue`): the line's outbound messages
that are `queued` or `scheduled` (filtered by `status` when given), sorted by
`scheduled_for` (or `created_at`), with `queue_position` = the index,
`is_new_contact: false`, `body` (`""` for none), `scheduled_for` (or `created_at` when it has
none), `target_activity_hour` = `quiet_hours.until_hour` and `timezone` =
`quiet_hours.time_zone` for a `quiet_hours` hold (otherwise `null` and the
line's timezone). The summary
counts queued and scheduled messages, `total_delivered_to_device: 0`, the
first and last `scheduled_for`, and `waiting_by_reason` counts scheduled
messages by `schedule_reason`.

**D-16. Chats and messages.** `listChats` sorts by `last_message_at` then id,
both descending; filters `line_id`, `since` (`last_message_at` ≥ since) and
`health` (comma-separated statuses); 20 per page by default; the cursor is
base64url of the offset. `listMessages` sorts by `created_at` (or
`scheduled_for` with `sort=scheduled_for`, which skips messages without one),
`desc` by default (`asc` for `scheduled_for`), then by id; filters `line_id`,
`contact` (normalized handle), `since`, `until` and `status`; 25 per page by
default, same cursor. `getChat` and `getMessage` return `null` for an unknown
id. Participants are the chat's `members`, each with `joined_at` =
`participants_joined_at` (404 for an unknown chat).

**D-17. Other.** A key check answers `{ok: true, kind: "demo", lines: <the
number of lines>}`. `attention` returns the fixture rows. `apiStatus` returns
`api_status`. `fleet` returns `fleet`. Webhooks list the `webhooks` rows (no
`deliveries`); deliveries of a subscription are its `deliveries`.

## 4. Writes

Every refusal is the error the real API would give: `{status, code}` with
`trace_id` and `request_id` both `"demo"`, no message. Checks run in the order
listed.

**D-18. Send** (`POST /v1/messages`):

1. Unknown line: 404 `not_found`. Line not `active`: 403 `line_not_active`.
2. `to` an email: 400 `bad_request`. `to` (normalized) outside
   +1 202 555-0100…0199: 400 `bad_request`. The demo never accepts another
   number.
3. Body over 5,000 characters: 400 `validation_failed` (`body`/`too_big`). No
   body and no file: 400 `validation_failed` (`body`/`required`). The same
   file twice: 500 `internal_error`.
4. Idempotency per line: the same key with the same payload (the input with
   the normalized `to`) returns the stored message; another payload is 409
   `idempotency_conflict`.
5. Inbound-only line and the contact never wrote on this line: 403
   `outbound_first_forbidden`.
6. `reply_to_message_id` unknown: 404 `not_found`; on another line: 422
   `reply_to_cross_line`.
7. A file that is unknown or was received (not uploaded): 404 `not_found`. A
   file that is not `ready` is left out silently.

Then: a new 1:1 chat is created when the line has none for the contact (on a
shared line with `outbound_number` = the line's `new_chat_outbound_number`).
The message is `scheduled` with `schedule_reason: "quiet_hours"` and
`scheduled_for` = the next `quiet_hours.until_hour` in `quiet_hours.time_zone`
when the contact is a `night` contact, `ignore_quiet_hours` is not set and
the line is not shared; otherwise it is `queued` with `scheduled_for` = now.
`kind` is `voice` when there is no body and one audio file.
`use_typing_indicator` is `false` on Android lines and for a new contact,
otherwise the request's value (default `true`). `reply_lane` is set when the
contact's last inbound message is under 24 h old. `queue_info` carries
`queue_position` (1 held, 0 otherwise), `is_new_contact`, the usage counters
before this send, `reply_lane`, `messages_ahead_in_queue` and, when held,
`target_activity_hour` and `next_slot_available_at`. Usage counters go up
(total, hourly, minute; replies on the reply lane; new or known). After 60 ms
the backend sends `message.scheduled` or `message.queued`. A held message
stays held; any other goes on to D-19.

**D-19. Delivery.** The contact's `uses` decides the service: iMessage, or
SMS or RCS. On an Android line the service is RCS for an RCS contact and SMS
otherwise.

- A Mac (BYOD) line whose `sms_fallback` is not `active`, sending to a
  contact who does not use iMessage: `message.failed` with no `error_code`.
- With probability `DEMO_FAIL_RATE`: `message.failed`, `error_code` `null`
  or `carrier_unavailable` (half each); `error_message` is set only with a
  code.
- SMS or RCS: on a non-Android line, `message.fallback_triggered` (with
  `fallback_service` and `triggered_at`), then a failure with probability 2 ×
  `DEMO_FAIL_RATE`; otherwise `message.sent`. SMS and RCS stop at `sent`.
- iMessage: `message.sent`, then `message.delivered`, then `message.read`
  unless the line is BYOD with `read_receipts_in` not `active`. About 15% of
  the time `delivered` comes before `sent`.

A message that was cancelled or failed meanwhile moves no further, and the
contact sends no reply to it: look at its status when the reply is due, so
that a message that failed after its fall back or was cancelled gets none.

**D-20. Cancel** (`DELETE /v1/messages/{id}`): only `queued` or `scheduled`,
otherwise 409 `too_late_to_cancel`. Then `message.cancelled`.

**D-21. Reactions.** Add: 404 for an unknown message; 422
`sms_reactions_not_supported` unless the message's service is iMessage; 422
`multi_attachment_reaction` with more than one file; 422
`parent_not_yet_acked` on an outbound message typed on the device or not yet
`sent`, `delivered` or `read`. A BYOD line with `reactions_out` not `active`
accepts it and never reports it. Otherwise our earlier reaction is replaced
and `reaction.added` follows with a `reaction_id` that stays the same for that
message, `direction: "outbound"` and `actor_handle` = the line's number.
Remove: `{removed: false}` when we have none; otherwise `{removed: true}` and
`reaction.removed`.

**D-22. Mark read** (`POST /v1/chats/{id}/read`): 404 for an unknown chat; 422
`unsupported_handle` for an email contact (recorded in `calls` all the same).
Every inbound message of the chat with no `read_at` gets `read_at` = now and a
`message.read` event with `chat_id`.

**D-23. Typing.** Start: 404 for an unknown chat, 422 `unsupported_handle` for
a group; returns `expires_at` = now + 15 s. Stop: 404 for an unknown chat.

**D-24. Contact card**
(`POST /v1/chats/{id}/share-contact-card`): 404 for an unknown chat; the same
key again is 409 `idempotency_conflict`; no `first_name`, or none of phone,
email or organization: 400 `validation_failed` (`first_name`/`required`). It
builds a vCard 3.0 file (`<first_name>.vcf`, `text/vcard`, ready) and sends it
as D-18 with the key `card-<key>` and the card's `ignore_quiet_hours`.

**D-25. Lookup** (`POST /v1/lookup`): a known contact answers at once
(`imessage` = uses iMessage). An email or a number outside the demo range:
`imessage: null`, not pending. Another demo number: the first lookup is
`pending: true, retry_after: 2`; later ones answer `imessage` = its last digit
is even.

**D-26. Upload** (`POST /v1/attachments`): idempotent by key. A file over
100,000,000 bytes gets the warning `large_attachment_may_delay_delivery`. It
starts `uploading`; after 1,500 ms it gets `uploaded_at` and becomes `ready`,
or, for audio, `failed` over 52,428,800 bytes, else `transcoding` and 1,500 ms
later `ready` as `audio/mp4` with `duration_ms` 4200.

**D-27. Download:** unknown, or no bytes: 404 `not_found`; past `expires_at`:
410 `attachment_expired`; not `ready`: 404 `not_found`.

**D-28. Line label** (`PATCH /v1/lines/{id}`): merges `metadata` into the
line's, as iSnap does: a key set to `null` is removed, a key that is not sent
is kept (`null` when none is left).

**D-29. Webhook actions:** replay and turn on only record the call.

## 5. Inbound and autoplay

**D-30. A contact writes** (`POST /api/demo` `inbound`, autoplay, replies;
an unknown chat answers `null`): in a group the sender is a random member. The service follows the contact's
`uses` (on an Android line RCS or SMS). On an Android line, or a BYOD line
with `typing_in` active, and never in a group: `typing_indicator.started`,
then after 2,500 ms `typing_indicator.stopped` and the message. The message is
`message.received` with `chat_id`, `contact_name` and `received_at`, a body
picked from `replies`, and it updates the chat's health (`last_inbound_at`,
`unanswered_outbound: 0`, `healthy` unless opted out). With probability 0.3 on
an iMessage message, the contact also likes our newest sent iMessage message
(`reaction.received`, replacing that contact's earlier reaction on it).

**D-31. Autoplay** (`DEMO_AUTOPLAY`, on unless `false`): a contact of a
random chat with a phone handle writes every 45,000 ms, and a contact replies
after each of our sends (5,000 ms after an SMS or RCS send, 6,500 ms after an
iMessage send).

## 6. Timing

Every delay is the base below divided by `DEMO_SPEED` (a number, floor 0.1).

| Step | Base ms |
| - | - |
| `message.queued` or `message.scheduled` after a send | 60 |
| iMessage `sent` / `delivered` / `read` | 1,500 / 2,500 / 4,000 |
| iMessage, delivered first: `delivered` / `sent` | 1,500 / 1,700 |
| SMS or RCS: fallback and `sent`, or `failed` | 1,500 |
| A failure (fail rate, or a Mac with no SMS) | 1,500 |
| A reply after our send (autoplay) | 5,000 SMS or RCS, 6,500 iMessage |
| A duplicate delivery of the same event | 300 |
| `message.cancelled` | 50 |
| `reaction.added` / `reaction.removed` | 700 / 500 |
| `message.read` after mark read | 30 |
| Typing stopped and the message, after typing started | 2,500 |
| Upload `uploading` → `ready` or `transcoding` → `ready` | 1,500 + 1,500 |
| Autoplay inbound | 45,000 |

## 7. Randomness

**D-32.** Draws use mulberry32 seeded with `DEMO_SEED`:

```
a = (floor(seed), or 1 when that is 0) >>> 0
next(): a = (a + 0x6D2B79F5) >>> 0
        t = imul(a ^ (a >>> 15), a | 1)
        t ^= t + imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
```

The order of draws is not part of the contract: a version may draw in its own
order. No conformance test depends on a random draw (`DEMO_FAIL_RATE=0`,
`DEMO_AUTOPLAY=false`).

## 8. The `calls` log

**D-33.** The demo records every write in `calls`, returned by
`GET /api/demo` as `{calls: [{op, id, at}]}`, oldest first, with `at` the
time of the call. Exactly these 13 op names:

| `op` | `id` |
| - | - |
| `lines.patch` | line id |
| `messages.send` | the new message id |
| `messages.cancel` | message id |
| `messages.addReaction` | message id |
| `messages.removeReaction` | message id |
| `chats.markRead` | chat id |
| `chats.typingStart` | chat id |
| `chats.typingStop` | chat id |
| `chats.shareContactCard` | chat id (after its `messages.send`) |
| `lookup.check` | the from-line id, or `""` |
| `attachments.create` | attachment id |
| `webhooks.replay` | delivery id |
| `webhooks.update` | subscription id |

A call is recorded once its checks pass, except `chats.markRead` (recorded
before the email check), `lookup.check` (always) and
`messages.removeReaction` (recorded even when there is nothing to remove). A
repeated upload key is not recorded again. A reset clears the log.

## 9. Reset

**D-34.** A reset (`POST /api/demo` with `{"action": "reset"}`) starts the
demo again: a fresh generator seeded with `DEMO_SEED` (so the ids are the
same as at the first boot), a new base time, an empty store (every table
emptied, the `change_log` seq counting on: PORTING.md P-61), the throttles of
the app forgotten, then the boot of D-8.
The answer comes only after the first reconcile has finished (at most about
3 s), and then the live channel sends `resync`.
