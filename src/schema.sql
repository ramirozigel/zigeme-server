-- Esquema inicial de ZIGEME. Pensado para Tienda Nube y Shopify (columna "platform").

CREATE TABLE IF NOT EXISTS companies (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT,
  email         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cada tienda vinculada (una empresa puede tener varias, en distintas plataformas).
CREATE TABLE IF NOT EXISTS stores (
  id                 BIGSERIAL PRIMARY KEY,
  company_id         BIGINT REFERENCES companies(id),
  platform           TEXT NOT NULL CHECK (platform IN ('tiendanube','shopify')),
  platform_store_id  TEXT NOT NULL,
  name               TEXT,
  url                TEXT,
  access_token       TEXT,           -- se borra al desinstalar
  scopes             TEXT,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','uninstalled','suspended')),
  welcome_coupon_pct NUMERIC(5,2),   -- cupón de bienvenida para socios que no compraron
  installed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  uninstalled_at     TIMESTAMPTZ,
  UNIQUE (platform, platform_store_id)
);

-- Cuenta de persona (comprador). DNI, email y fecha de nacimiento obligatorios al registrarse.
CREATE TABLE IF NOT EXISTS people (
  id             BIGSERIAL PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  dni            TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  birth_date     DATE NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cada venta que sumó (o puede sumar) puntos. Clave única = no se suma dos veces.
CREATE TABLE IF NOT EXISTS purchases (
  id                 BIGSERIAL PRIMARY KEY,
  store_id           BIGINT NOT NULL REFERENCES stores(id),
  platform_order_id  TEXT,            -- null en ventas cargadas a mano
  origin             TEXT NOT NULL CHECK (origin IN ('online','manual')),
  buyer_email        TEXT,
  buyer_dni          TEXT,
  person_id          BIGINT REFERENCES people(id), -- null = puntos pendientes hasta que se registre
  amount             NUMERIC(14,2) NOT NULL,
  currency           TEXT,
  brand_points       INTEGER NOT NULL,
  zigeme_points      INTEGER NOT NULL,
  status             TEXT NOT NULL DEFAULT 'credited' CHECK (status IN ('credited','reversed')),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, platform_order_id)
);
CREATE INDEX IF NOT EXISTS purchases_email_idx ON purchases (buyer_email) WHERE person_id IS NULL;
CREATE INDEX IF NOT EXISTS purchases_dni_idx   ON purchases (buyer_dni)   WHERE person_id IS NULL;

-- Libro de movimientos de puntos. El saldo es la suma. store_id null = puntos ZIGEME generales.
CREATE TABLE IF NOT EXISTS point_movements (
  id           BIGSERIAL PRIMARY KEY,
  person_id    BIGINT NOT NULL REFERENCES people(id),
  store_id     BIGINT REFERENCES stores(id),
  points       INTEGER NOT NULL,       -- positivo suma, negativo resta
  reason       TEXT NOT NULL,          -- purchase | reversal | redemption | birthday | welcome
  purchase_id  BIGINT REFERENCES purchases(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS point_movements_person_idx ON point_movements (person_id, store_id);

-- Premios que ofrece cada tienda (o ZIGEME si store_id es null).
CREATE TABLE IF NOT EXISTS rewards (
  id            BIGSERIAL PRIMARY KEY,
  store_id      BIGINT REFERENCES stores(id),
  title         TEXT NOT NULL,
  cost_points   INTEGER NOT NULL CHECK (cost_points > 0),
  coupon_type   TEXT NOT NULL CHECK (coupon_type IN ('percentage','absolute','shipping')),
  coupon_value  NUMERIC(12,2),
  valid_days    INTEGER NOT NULL DEFAULT 30,
  active        BOOLEAN NOT NULL DEFAULT true
);

-- Cada canje: genera un cupón de uso único en la tienda.
CREATE TABLE IF NOT EXISTS redemptions (
  id                 BIGSERIAL PRIMARY KEY,
  person_id          BIGINT NOT NULL REFERENCES people(id),
  reward_id          BIGINT NOT NULL REFERENCES rewards(id),
  store_id           BIGINT NOT NULL REFERENCES stores(id),
  coupon_code        TEXT,
  platform_coupon_id TEXT,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','issued','failed')),
  error              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Registro de webhooks recibidos (sirve para no procesar dos veces y para depurar).
CREATE TABLE IF NOT EXISTS webhook_events (
  id           BIGSERIAL PRIMARY KEY,
  platform     TEXT NOT NULL,
  event        TEXT NOT NULL,
  store_ref    TEXT,
  resource_id  TEXT,
  payload      JSONB NOT NULL,
  processed_at TIMESTAMPTZ,
  error        TEXT,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v2: app de cliente
ALTER TABLE people ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS color TEXT;

-- Códigos para verificar el email (se guarda el hash, no el código).
CREATE TABLE IF NOT EXISTS email_codes (
  id          BIGSERIAL PRIMARY KEY,
  person_id   BIGINT NOT NULL REFERENCES people(id),
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ
);

-- Cupón de bienvenida: uno por persona y tienda.
CREATE TABLE IF NOT EXISTS welcome_coupons (
  id                 BIGSERIAL PRIMARY KEY,
  person_id          BIGINT NOT NULL REFERENCES people(id),
  store_id           BIGINT NOT NULL REFERENCES stores(id),
  coupon_code        TEXT NOT NULL,
  platform_coupon_id TEXT,
  pct                NUMERIC(5,2) NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (person_id, store_id)
);

-- v3: cuenta de empresa con login propio y varias tiendas
ALTER TABLE companies ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS login_email TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS companies_login_email_idx ON companies (login_email) WHERE login_email IS NOT NULL;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS logo TEXT;

-- v4: saber qué cupones de ZIGEME se usaron (llega en la orden pagada)
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS used_purchase_id BIGINT REFERENCES purchases(id);
ALTER TABLE welcome_coupons ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;
ALTER TABLE welcome_coupons ADD COLUMN IF NOT EXISTS used_purchase_id BIGINT REFERENCES purchases(id);
CREATE INDEX IF NOT EXISTS purchases_store_date_idx ON purchases (store_id, created_at);

-- v5: tarjeta de sellos (la activa cada tienda). Un sello por compra que supere el mínimo, sin contar el envío.
CREATE TABLE IF NOT EXISTS stamp_programs (
  store_id       BIGINT PRIMARY KEY REFERENCES stores(id),
  active         BOOLEAN NOT NULL DEFAULT false,
  min_amount     NUMERIC(14,2) NOT NULL DEFAULT 0,
  stamps_needed  INTEGER NOT NULL DEFAULT 6 CHECK (stamps_needed BETWEEN 2 AND 20),
  reward_title   TEXT NOT NULL DEFAULT 'Premio de la tarjeta',
  reward_type    TEXT NOT NULL DEFAULT 'percentage' CHECK (reward_type IN ('percentage','absolute','shipping')),
  reward_value   NUMERIC(12,2),
  valid_days     INTEGER NOT NULL DEFAULT 30,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS stamp BOOLEAN NOT NULL DEFAULT false;
-- Cada tarjeta completa que se canjeó por un cupón (gasta stamps_used sellos).
CREATE TABLE IF NOT EXISTS stamp_cards (
  id                 BIGSERIAL PRIMARY KEY,
  person_id          BIGINT NOT NULL REFERENCES people(id),
  store_id           BIGINT NOT NULL REFERENCES stores(id),
  stamps_used        INTEGER NOT NULL,
  title              TEXT NOT NULL,
  coupon_code        TEXT,
  platform_coupon_id TEXT,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','issued','failed')),
  end_date           DATE,
  used_at            TIMESTAMPTZ,
  used_purchase_id   BIGINT REFERENCES purchases(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
); -- data URL chica (PNG/JPG/WebP)

-- v6: "¿Olvidaste tu clave?". Links de un solo uso (se guarda el hash, no el link).
CREATE TABLE IF NOT EXISTS password_resets (
  id          BIGSERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('person','company')),
  account_id  BIGINT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_resets_account_idx ON password_resets (kind, account_id);

-- v7: panel de administrador (solo los emails de ADMIN_EMAILS).
-- Pago del fee mensual (lo marca el administrador a mano) y suspensión por falta de pago.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'prueba';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS paid_until DATE;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS billing_note TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS suspended_reason TEXT;
-- Cuenta de cada administrador (el email tiene que estar además en ADMIN_EMAILS).
CREATE TABLE IF NOT EXISTS admin_accounts (
  email         TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Intentos de entrada (para frenar a quien prueba claves).
CREATE TABLE IF NOT EXISTS admin_login_attempts (
  id          BIGSERIAL PRIMARY KEY,
  email       TEXT NOT NULL,
  ok          BOOLEAN NOT NULL,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_login_attempts_idx ON admin_login_attempts (email, created_at);
-- Código de 6 números que llega por email en cada entrada (segundo paso, se guarda el hash).
CREATE TABLE IF NOT EXISTS admin_codes (
  id          BIGSERIAL PRIMARY KEY,
  email       TEXT NOT NULL,
  pending_hash TEXT NOT NULL UNIQUE,
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Links de un solo uso para crear o cambiar la clave del administrador (se guarda el hash).
CREATE TABLE IF NOT EXISTS admin_login_links (
  id          BIGSERIAL PRIMARY KEY,
  email       TEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Sesiones abiertas del panel (se pueden cerrar desde el servidor).
CREATE TABLE IF NOT EXISTS admin_sessions (
  id          BIGSERIAL PRIMARY KEY,
  email       TEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  closed_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Registro de todo lo que hace un administrador (quién, qué, cuándo).
CREATE TABLE IF NOT EXISTS admin_audit (
  id          BIGSERIAL PRIMARY KEY,
  admin_email TEXT NOT NULL,
  action      TEXT NOT NULL,
  store_id    BIGINT REFERENCES stores(id),
  person_id   BIGINT REFERENCES people(id),
  detail      JSONB,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_store_idx ON admin_audit (store_id, created_at);

-- v8: producto de regalo. Si product_id tiene valor, el premio es ese producto gratis:
-- al canjear se crea un cupón de monto fijo (= precio del producto) limitado a ese producto.
ALTER TABLE rewards ADD COLUMN IF NOT EXISTS product_id TEXT;
ALTER TABLE rewards ADD COLUMN IF NOT EXISTS product_name TEXT;
ALTER TABLE rewards ADD COLUMN IF NOT EXISTS product_image TEXT;
ALTER TABLE rewards ADD COLUMN IF NOT EXISTS product_url TEXT;
ALTER TABLE rewards ADD COLUMN IF NOT EXISTS product_price NUMERIC(14,2);

-- v9: pedidos de soporte y botón de arrepentimiento (Res. 424/2020 SCI).
-- Cada pedido tiene un código (ej. ARR-7K3QF2) que se le manda a la persona como constancia.
CREATE TABLE IF NOT EXISTS support_requests (
  id          BIGSERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL CHECK (kind IN ('arrepentimiento')),
  name        TEXT NOT NULL,
  email       TEXT NOT NULL,
  dni         TEXT,
  coupon_code TEXT,
  store_name  TEXT,
  detail      TEXT,
  redemption_id BIGINT REFERENCES redemptions(id),
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','rejected')),
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_requests_email_idx ON support_requests (email, created_at);

-- v10: anular canjes desde el panel de administrador (arrepentimiento o reclamo).
-- El cupón se borra en la tienda y los puntos vuelven con un movimiento 'redemption_refund'.
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS cancelled_by TEXT;
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS resolved_by TEXT;
ALTER TABLE support_requests ADD COLUMN IF NOT EXISTS resolution TEXT;

-- v: cobro por Tienda Nube (Billing). Estado de la suscripción que avisa Tienda Nube por webhook.
-- NULL o 'active' = al día; 'churn' = dejó de pagar; 'suspended' = Tienda Nube suspendió la app.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS tn_subscription TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS tn_subscription_at TIMESTAMPTZ;

-- v11: niveles de cliente por tienda (Bronce, Gold, Platinum, Zafiro).
-- El nivel sale de lo gastado en la tienda en los últimos "months" meses (compras acreditadas, sin envío
-- y sin las canceladas). Bronce = desde la primera compra; la tienda elige el monto mínimo de los otros tres.
CREATE TABLE IF NOT EXISTS tier_programs (
  store_id      BIGINT PRIMARY KEY REFERENCES stores(id),
  active        BOOLEAN NOT NULL DEFAULT false,
  months        INTEGER NOT NULL DEFAULT 12 CHECK (months BETWEEN 1 AND 24),
  gold_min      NUMERIC(14,2) NOT NULL,
  platinum_min  NUMERIC(14,2) NOT NULL,
  zafiro_min    NUMERIC(14,2) NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (gold_min > 0 AND platinum_min > gold_min AND zafiro_min > platinum_min)
);

-- v12: email del día siguiente a cada compra (puntos totales, sumados y premios para canjear).
-- La tienda lo puede apagar desde su panel. recap_sent_at = ya se avisó esa compra.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS purchase_email BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS recap_sent_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS purchases_recap_idx ON purchases (created_at) WHERE recap_sent_at IS NULL;
-- Emails que se dieron de baja de los resúmenes de compra (con o sin cuenta en ZIGEME).
CREATE TABLE IF NOT EXISTS email_opt_outs (
  email       TEXT PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v14: notificaciones al celular (puntos, premios, cupones por vencer y promociones de tus marcas).
-- Claves propias del servidor que se generan solas la primera vez (ej. las que firman las notificaciones web).
CREATE TABLE IF NOT EXISTS app_keys (
  name        TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Celulares y navegadores donde la persona activó los avisos. channel = por dónde se manda: hoy 'web';
-- para las apps de App Store y Google Play se suma otro canal y endpoint guarda el token del celular.
CREATE TABLE IF NOT EXISTS push_devices (
  id          BIGSERIAL PRIMARY KEY,
  person_id   BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  channel     TEXT NOT NULL DEFAULT 'web',
  endpoint    TEXT NOT NULL UNIQUE,
  keys        JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_ok_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS push_devices_person_idx ON push_devices (person_id);
-- Qué quiere recibir cada persona. Sin fila = todo menos promociones, que se aceptan aparte (promos_at = cuándo).
CREATE TABLE IF NOT EXISTS person_notifications (
  person_id   BIGINT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  puntos      BOOLEAN NOT NULL DEFAULT true,
  premios     BOOLEAN NOT NULL DEFAULT true,
  cupones     BOOLEAN NOT NULL DEFAULT true,
  promos      BOOLEAN NOT NULL DEFAULT false,
  promos_at   TIMESTAMPTZ
);
-- Marcas de las que la persona no quiere avisos.
CREATE TABLE IF NOT EXISTS person_store_mutes (
  person_id   BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  store_id    BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  PRIMARY KEY (person_id, store_id)
);
-- Avisos que cada tienda apagó o cambió. Sin fila = prendido con el texto de ZIGEME; body NULL = texto de ZIGEME.
CREATE TABLE IF NOT EXISTS store_notifications (
  store_id    BIGINT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('puntos','premio','sello','cupon','promo')),
  active      BOOLEAN NOT NULL DEFAULT true,
  body        TEXT,
  PRIMARY KEY (store_id, kind)
);
-- Avisos mandados. La clave única evita mandar dos veces el mismo (ej. 'compra:12', 'canje:7').
CREATE TABLE IF NOT EXISTS notifications_sent (
  id          BIGSERIAL PRIMARY KEY,
  person_id   BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  store_id    BIGINT REFERENCES stores(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  dedupe_key  TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (person_id, dedupe_key)
);
-- announced_at NULL = premio o tarjeta de sellos que todavía no se avisó como promoción nueva.
-- Lo que ya existía al crear la columna queda como avisado (toma el DEFAULT, que después se saca).
ALTER TABLE rewards ADD COLUMN IF NOT EXISTS announced_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE rewards ALTER COLUMN announced_at DROP DEFAULT;
ALTER TABLE stamp_programs ADD COLUMN IF NOT EXISTS announced_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE stamp_programs ALTER COLUMN announced_at DROP DEFAULT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS last_promo_at TIMESTAMPTZ;

-- v15: los comercios entran con un código de un solo uso que llega por email (sin clave).
-- company_id solo se completa cuando el código confirma un cambio de email.
CREATE TABLE IF NOT EXISTS company_codes (
  id          BIGSERIAL PRIMARY KEY,
  company_id  BIGINT REFERENCES companies(id),
  email       TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_codes_idx ON company_codes (email, created_at);
