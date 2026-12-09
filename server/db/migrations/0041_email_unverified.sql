-- An address nobody has proved: set when a person changes their own sign-in email (no message is sent to the new
-- address) and when an account is made through an invite link (the link is not tied to an address, so the person
-- types any). Single sign-on and the directory link a sign-in to the account that has the provider's email address;
-- they must not link to an account whose address was only claimed, or someone could squat a newcomer's address and share
-- that person's account. An administrator can mark an address as checked (PUT /admin/users/:id/email-verified).
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_unverified boolean NOT NULL DEFAULT false;
