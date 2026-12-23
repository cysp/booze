-- Run only under full closure. See docs/clerk-migration.md.
-- Bind new Clerk subject, internal user ID, current Clerk subject and site ID.
UPDATE users SET clerk_user_id = ?1
WHERE id = ?2 AND clerk_user_id = ?3 AND ?1 <> ?3
  AND ?1 GLOB 'user_?*' AND ?1 NOT GLOB '*[^A-Za-z0-9_]*'
  AND ?3 GLOB 'user_?*' AND ?3 NOT GLOB '*[^A-Za-z0-9_]*'
  AND NOT EXISTS (SELECT 1 FROM users WHERE clerk_user_id = ?1)
  AND (SELECT count(*) FROM site_memberships WHERE site_id = ?4) = 1
  AND (SELECT count(*) FROM site_memberships WHERE user_id = ?2) = 1
  AND EXISTS (SELECT 1 FROM site_memberships
              WHERE site_id = ?4 AND user_id = ?2 AND role = 'owner')
RETURNING id;
