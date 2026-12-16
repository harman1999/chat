import { query, queryOne } from "../db/client";
import type { SamlSettings } from "../lib/saml";

interface Row {
  enabled: boolean;
  label: string;
  idp_entity_id: string;
  sso_url: string;
  idp_certs: string[];
  email_attribute: string;
  name_attribute: string | null;
  allowed_domains: string[];
  auto_create: boolean;
  enforced: boolean;
}

const map = (row: Row): SamlSettings => ({
  enabled: row.enabled,
  label: row.label,
  idpEntityId: row.idp_entity_id,
  ssoUrl: row.sso_url,
  idpCerts: row.idp_certs,
  emailAttribute: row.email_attribute,
  nameAttribute: row.name_attribute,
  allowedDomains: row.allowed_domains,
  autoCreate: row.auto_create,
  enforced: row.enforced,
});

export const samlRepo = {
  async get(workspaceId: string): Promise<SamlSettings | null> {
    const row = await queryOne<Row>(`SELECT * FROM saml_providers WHERE workspace_id = $1`, [workspaceId]);
    return row ? map(row) : null;
  },

  async save(workspaceId: string, input: SamlSettings): Promise<void> {
    await query(
      `INSERT INTO saml_providers (workspace_id, enabled, label, idp_entity_id, sso_url, idp_certs, email_attribute, name_attribute,
                                   allowed_domains, auto_create, enforced)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (workspace_id) DO UPDATE SET
         enabled = $2, label = $3, idp_entity_id = $4, sso_url = $5, idp_certs = $6, email_attribute = $7, name_attribute = $8,
         allowed_domains = $9, auto_create = $10, enforced = $11, updated_at = now()`,
      [workspaceId, input.enabled, input.label, input.idpEntityId, input.ssoUrl, input.idpCerts, input.emailAttribute, input.nameAttribute, input.allowedDomains, input.autoCreate, input.enforced],
    );
  },
};
