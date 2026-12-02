# Glyph Auth and Supabase

Glyph is a static, single-page browser game. Its email/password account flow and
optional cloud saves use the existing Supabase project. The project URL and
publishable browser key are already set in `config.js`; no secret or
`service_role` key belongs in this app.

## Supabase setup already applied

The existing project has a `public.player_saves` table with row-level security.
Each authenticated user can read or change only the row whose `user_id` matches
their own Supabase user ID. The `delete_my_account()` function lets an
authenticated player delete their account; the associated save is removed by
the foreign-key cascade.

The source migration is also kept in `supabase/schema.sql`.

## Owner coin grants

The owner-grant functions use a private allowlist and the signed-in user's
existing row-level access. Your account is allowlisted in the connected project.
After deploying the updated app, sign in and open the account icon. Your profile
will show an **Owner coin grant** section where you can add 1–1,000,000 coins.
The server updates the cloud save, then the game reloads with the new balance.
Regular players do not see the control and cannot grant coins.

## Finish the Auth dashboard settings

In **Authentication → URL Configuration**:

- Set **Site URL** to the deployed site origin: `https://glyph-worlde.vercel.app`.
- Add that site and local development origins to **Redirect URLs**, for example
  `https://glyph-worlde.vercel.app/**` and `http://localhost:3000/**`.
- Under **Authentication → Providers → Email**, keep Email enabled. Email
  confirmation is recommended; the app already shows a confirmation message
  and asks the player to log in after confirming.

The app's password reset link returns to the page where the request was made.
Use an HTTP development server rather than opening `index.html` as a local file.
For production traffic, configure a custom SMTP provider under **Authentication
→ SMTP Settings**; Supabase's built-in sender is rate limited.

## Routing and access protection

This project has no framework router, server, or separate private pages. It is a
single public game page with an account modal, and guest play is part of its
existing behavior. The account modal shows profile and account controls only
for a signed-in user. Cloud save data is protected by database row-level
security, which is the enforceable security boundary for this static app.

A browser-only route check cannot secure private page content because a visitor
can download the static files directly. If Glyph later adds private pages or
user-specific server data, move those routes behind a server-side auth check
(for example, a framework with Supabase SSR) and keep row-level security on the
database.

## Save behavior

- The game continues to work locally for guests.
- Signed-in players sync their local save to Supabase after changes; the latest
  save wins when devices disagree.
- During account creation, players can import progress from the current guest
  save.
- Coins and stats remain client-side game data. Do not use them for competitive
  rewards without moving that logic to trusted server code.
- Usernames are display names stored in Supabase Auth metadata; email is used
  for login.
