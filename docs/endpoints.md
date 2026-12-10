# Qandle endpoints used

Qandle has no public API. These are the calls its own web front end makes. They were read from the front end's AngularJS sources (v3.44): `serverUtility.js`, `app.js`, `dashboard/home/service/dashboard.js` and `controller/dashboard.js`, and `dashboard/time-off/service/time-off.js`.

Base URL: `https://<company>.qandle.com/` (the API is served from the same host as the app).

Every call except login sends:

```
Authorization: Bearer <accessToken>
device: website
```

Responses are wrapped as `{ "status": "success" | "error", "message": "...", "data": ... }`.

## Login: `POST auth/login`
- Form-encoded body: `email`, `password`. The web form posts it with jQuery `$.post`.
- `data.accessToken` is the bearer token.
- If `data.otp_token` is present instead, the account needs an OTP step. That can't be automated.

## Today's state: `GET timeattendance/employee/clockin-time`
Also returns `shift_start_timestamp` and `shift_end_timestamp`. They reflect the account's shift, for example 09:00–18:00, with a `timezone` such as `Asia/Kolkata`.

`facedetection_required` can be `true` on an account, but no web front-end code reads it, and the web Clock In button sends no photo. The selfie capture belongs to Qandle's mobile app. If the server ever starts requiring a face on web punches, the punch will fail and the run will report it.

Fields used:
- `can_clock_in` (bool)
- `clock_in_second`: seconds since clock-in, used for the running counter
- `clock_in_time`: Unix seconds
- `shift_date_popup` (bool)
- `reporting_method`: `start_end_time` means self-reporting, which this tool does not support

The web UI shows **Clock Out** (you are clocked in) when `!can_clock_in && clock_in_second > 0`.

## Punch: `POST timeattendance/employee/clockinout`
- **It's a toggle:** the same call clocks you in or out depending on your current state. Always read the state first.
- Normally sent with no body. When `shift_date_popup` is true, the UI sends `{ "shift_date": "DD-MM-YYYY" }`.
- A successful clock-in returns `data.clock_in_time` greater than 0.

## Holidays: `GET employee/holiday/detail`
- `data.current_holiday_cycle`: array of `{ _id, name, date, is_restricted, status, is_holiday, weekend, ... }`.
- `date` is Unix seconds as a string, at IST midnight. `weekend` is the weekday name.
- Applied-for restricted holidays aren't flagged per item (only `approved_res_holiday` is, and it's a count), so they go in `skip-dates.txt`.
- The cycle covers the calendar year. 2027 holidays appear only once HR publishes them.

## Leave requests: `GET employee/leave`
- Array of requests. With none, Qandle answers `message: "Record not exist"`, `data: []`. The item shape below comes from the front end's code, not from a live record.
- `{ _id, name, from_date, to_date, from_leave_type, to_leave_type, status, from_hours, to_hours, ... }`.
- Day types, from `buildLeaveTypeMappingObject`: 1 full day, 2 first half, 3 second half. Hour-based leave sends `from_hours` and `to_hours` with no `to_date`.
- The run summary from `--action status` lists upcoming approved leave, so the first real leave you apply for shows whether it parses.
- Status codes, from `buildRequestList`:
  - 1 Pending
  - 2 Cancelled
  - 3 Approved
  - 4 Cancellation requested
  - 5 Modification requested
  - 6 Accelerate request
  - 7 Accelerated
  - 8 Admin approved
  - 9 Admin rejected
  - 10 Approver approved
  - 11 Approver rejected
  - 12 Team leader approved
  - 13 Team leader rejected
  - 14 Rejected
  - 15 Cancel request
  - 16 Escalated
- Treated as on leave: 3, 7, 8, 10, 12.
