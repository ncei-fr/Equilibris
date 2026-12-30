-- Plafond de blocages simultanés par visiteur sur /api/booking/hold.
-- À exécuter sur Neon AVANT de déployer le code qui l'utilise (sans effet sur le code précédent).
-- Empreinte seulement, jamais l'adresse IP.
ALTER TABLE slot_holds ADD COLUMN IF NOT EXISTS ip_hash TEXT;
