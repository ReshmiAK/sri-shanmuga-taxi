// Deleting an account. A customer or a driver can remove themselves; office accounts (admin, dispatcher)
// are managed by the admin instead.
//
// Removed for good: name, phone number, language, saved places, push tokens, and for a driver the photo,
// licence, licence details, vehicle link and review history.
// Kept, without any name or number: the trips themselves (fare, distance, times, addresses). Drivers'
// earnings and the company's accounts depend on them, and a customer or driver on the other side of a
// trip still sees it in their own history. The user row stays only as an empty, switched-off placeholder
// so those trips keep pointing at something; the phone number is freed, so the same person can sign up again.
const db = require('../db');
const rt = require('../realtime');
const { HttpError } = require('../utils');

const DELETABLE = ['customer', 'driver'];

// The active account behind a phone number, if it is one a person can delete themselves.
async function findDeletable(phone) {
  const { rows } = await db.query(`SELECT id, role FROM users WHERE phone = $1 AND is_active AND role = ANY($2)`, [phone, DELETABLE]);
  return rows[0] || null;
}

async function deleteAccount(userId) {
  let wasDriver = false;
  await db.tx(async (c) => {
    const u = (await c.query('SELECT id, phone, role, is_active FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
    if (!u || !u.is_active) throw new HttpError(404, 'No account found');
    if (!DELETABLE.includes(u.role)) throw new HttpError(403, 'Office accounts are removed by the admin.');

    const busy = await c.query(
      `SELECT 1 FROM rides
       WHERE (customer_id = $1 AND status IN ('scheduled','requested','assigned','arrived','started'))
          OR (driver_id = $1 AND status IN ('assigned','arrived','started'))
       LIMIT 1`,
      [userId]
    );
    if (busy.rowCount) throw new HttpError(409, 'Finish or cancel your current ride first, then delete your account.');

    await c.query('DELETE FROM push_tokens WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM saved_places WHERE user_id = $1', [userId]);
    await c.query('DELETE FROM recent_places WHERE user_id = $1', [userId]);

    if (u.role === 'customer') {
      await c.query(
        `UPDATE rides SET customer_name = 'Deleted user', customer_phone = 'deleted', notes = NULL, review = NULL, share_token = NULL
         WHERE customer_id = $1`,
        [userId]
      );
    } else {
      wasDriver = true;
      await c.query('DELETE FROM driver_documents WHERE driver_id = $1', [userId]);
      await c.query('DELETE FROM driver_events WHERE driver_id = $1', [userId]);
      await c.query('DELETE FROM drivers WHERE user_id = $1', [userId]); // also frees their vehicle
    }

    await c.query('DELETE FROM otps WHERE phone = $1', [u.phone]);
    await c.query(
      `UPDATE users SET phone = 'deleted-' || id, name = $2, password_hash = NULL, is_active = FALSE WHERE id = $1`,
      [userId, u.role === 'driver' ? 'Deleted driver' : 'Deleted user']
    );
  });

  rt.disconnectUser(userId);
  if (wasDriver) rt.toAdmins('driver:status', { driverId: userId, status: 'offline' });
}

module.exports = { findDeletable, deleteAccount };
