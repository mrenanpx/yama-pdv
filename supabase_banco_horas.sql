-- ============================================================================
-- YAMA PRINT PDV — TABELAS DO CONTROLE DE BANCO DE HORAS E REGISTRO DE PONTO
-- Execute este script no "SQL Editor" do painel do Supabase.
-- Seguro para rodar novamente: atualiza tabelas existentes sem apagar dados!
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.banco_horas_funcionarios (
  id UUID PRIMARY KEY,
  unidade TEXT NOT NULL,
  nome TEXT NOT NULL,
  cargo TEXT DEFAULT '',
  data_nascimento TEXT DEFAULT '',
  entrada_seg_sex TEXT DEFAULT '',
  entrada_sabado TEXT DEFAULT '',
  carga_seg_sex_min INTEGER,
  almoco_seg_sex_min INTEGER,
  carga_sabado_min INTEGER,
  almoco_sabado_min INTEGER,
  tolerancia_min INTEGER,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Garante colunas novas caso a tabela já tenha sido criada anteriormente
ALTER TABLE public.banco_horas_funcionarios
  ADD COLUMN IF NOT EXISTS data_nascimento TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS entrada_seg_sex TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS entrada_sabado TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS carga_seg_sex_min INTEGER,
  ADD COLUMN IF NOT EXISTS almoco_seg_sex_min INTEGER,
  ADD COLUMN IF NOT EXISTS carga_sabado_min INTEGER,
  ADD COLUMN IF NOT EXISTS almoco_sabado_min INTEGER,
  ADD COLUMN IF NOT EXISTS tolerancia_min INTEGER;

-- Migra e limpa automaticamente dados temporários salvos na coluna cargo antes da criação das colunas novas
UPDATE public.banco_horas_funcionarios
SET
  data_nascimento = COALESCE(NULLIF(data_nascimento, ''), (cargo::jsonb ->> 'dn')),
  entrada_seg_sex = COALESCE(NULLIF(entrada_seg_sex, ''), (cargo::jsonb ->> 'e1')),
  entrada_sabado  = COALESCE(NULLIF(entrada_sabado, ''),  (cargo::jsonb ->> 'e2')),
  cargo = ''
WHERE cargo LIKE '{"dn":%';

CREATE INDEX IF NOT EXISTS idx_bh_funcionarios_unidade
  ON public.banco_horas_funcionarios (unidade, ativo);

CREATE TABLE IF NOT EXISTS public.banco_horas_lancamentos (
  id UUID PRIMARY KEY,
  funcionario_id UUID NOT NULL REFERENCES public.banco_horas_funcionarios(id) ON DELETE CASCADE,
  unidade TEXT NOT NULL,
  data DATE NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('POSITIVA', 'NEGATIVA', 'AJUSTE')),
  minutos INTEGER NOT NULL,
  observacao TEXT DEFAULT '',
  excluido BOOLEAN NOT NULL DEFAULT FALSE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bh_lancamentos_unidade_data
  ON public.banco_horas_lancamentos (unidade, data);

CREATE INDEX IF NOT EXISTS idx_bh_lancamentos_funcionario
  ON public.banco_horas_lancamentos (funcionario_id);

-- Configuração de Jornada e Tolerância por Unidade
CREATE TABLE IF NOT EXISTS public.banco_horas_config (
  unidade TEXT PRIMARY KEY,
  entrada_seg_sex TEXT NOT NULL DEFAULT '09:00',
  carga_seg_sex_min INTEGER NOT NULL DEFAULT 480,
  almoco_seg_sex_min INTEGER NOT NULL DEFAULT 60,
  entrada_sabado TEXT NOT NULL DEFAULT '09:00',
  carga_sabado_min INTEGER NOT NULL DEFAULT 300,
  almoco_sabado_min INTEGER NOT NULL DEFAULT 0,
  tolerancia_min INTEGER NOT NULL DEFAULT 5,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Registros Diários de Batidas de Ponto
CREATE TABLE IF NOT EXISTS public.banco_horas_ponto (
  id TEXT PRIMARY KEY,
  funcionario_id UUID NOT NULL REFERENCES public.banco_horas_funcionarios(id) ON DELETE CASCADE,
  unidade TEXT NOT NULL,
  data DATE NOT NULL,
  entrada TEXT,
  saida_almoco TEXT,
  volta_almoco TEXT,
  saida TEXT,
  lancamento_id UUID,
  saldo_minutos INTEGER,
  sem_almoco_modo TEXT,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bh_ponto_unidade_data
  ON public.banco_horas_ponto (unidade, data);

-- Habilita RLS com acesso para a aplicação
ALTER TABLE public.banco_horas_funcionarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.banco_horas_lancamentos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.banco_horas_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.banco_horas_ponto ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'banco_horas_funcionarios' AND policyname = 'Acesso total banco_horas_funcionarios'
  ) THEN
    CREATE POLICY "Acesso total banco_horas_funcionarios"
      ON public.banco_horas_funcionarios
      FOR ALL USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'banco_horas_lancamentos' AND policyname = 'Acesso total banco_horas_lancamentos'
  ) THEN
    CREATE POLICY "Acesso total banco_horas_lancamentos"
      ON public.banco_horas_lancamentos
      FOR ALL USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'banco_horas_config' AND policyname = 'Acesso total banco_horas_config'
  ) THEN
    CREATE POLICY "Acesso total banco_horas_config"
      ON public.banco_horas_config
      FOR ALL USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'banco_horas_ponto' AND policyname = 'Acesso total banco_horas_ponto'
  ) THEN
    CREATE POLICY "Acesso total banco_horas_ponto"
      ON public.banco_horas_ponto
      FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

-- ============================================================================
-- VIEW PRONTA PARA CONSULTA DE SALDO (USADA PELO APP DE CONSULTA DE PREÇOS)
-- ============================================================================
CREATE OR REPLACE VIEW public.vw_saldo_banco_horas AS
SELECT
  f.id AS funcionario_id,
  f.unidade,
  f.nome,
  COALESCE(f.cargo, '') AS cargo,
  COALESCE(SUM(CASE WHEN l.excluido = FALSE THEN l.minutos ELSE 0 END), 0)::INTEGER AS saldo_minutos,
  CASE
    WHEN COALESCE(SUM(CASE WHEN l.excluido = FALSE THEN l.minutos ELSE 0 END), 0) = 0 THEN '00:00'
    ELSE
      (CASE WHEN SUM(CASE WHEN l.excluido = FALSE THEN l.minutos ELSE 0 END) > 0 THEN '+' ELSE '-' END) ||
      LPAD((ABS(SUM(CASE WHEN l.excluido = FALSE THEN l.minutos ELSE 0 END)) / 60)::TEXT, 2, '0') || ':' ||
      LPAD((ABS(SUM(CASE WHEN l.excluido = FALSE THEN l.minutos ELSE 0 END)) % 60)::TEXT, 2, '0')
  END AS saldo_formatado
FROM public.banco_horas_funcionarios f
LEFT JOIN public.banco_horas_lancamentos l
  ON l.funcionario_id = f.id
WHERE f.ativo = TRUE
GROUP BY f.id, f.unidade, f.nome, f.cargo
ORDER BY f.unidade, f.nome;

-- Habilita atualização em TEMPO REAL (Supabase Realtime) para outros apps
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.banco_horas_funcionarios;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.banco_horas_lancamentos;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.banco_horas_config;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.banco_horas_ponto;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
