-- ============================================================================
-- YAMA PRINT PDV — TABELAS DO CONTROLE DE BANCO DE HORAS
-- Execute este script no "SQL Editor" do painel do Supabase para habilitar
-- o armazenamento relacional em nuvem dos funcionários e lançamentos de horas.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.banco_horas_funcionarios (
  id UUID PRIMARY KEY,
  unidade TEXT NOT NULL,
  nome TEXT NOT NULL,
  cargo TEXT DEFAULT '',
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

-- Habilita RLS com acesso para a aplicação (seguindo o padrão de caixa_sessoes e vendas)
ALTER TABLE public.banco_horas_funcionarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.banco_horas_lancamentos ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'banco_horas_funcionarios' AND policyname = 'Acesso total banco_horas_funcionarios'
  ) THEN
    CREATE POLICY "Acesso total banco_horas_funcionarios"
      ON public.banco_horas_funcionarios
      FOR ALL
      USING (true)
      WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'banco_horas_lancamentos' AND policyname = 'Acesso total banco_horas_lancamentos'
  ) THEN
    CREATE POLICY "Acesso total banco_horas_lancamentos"
      ON public.banco_horas_lancamentos
      FOR ALL
      USING (true)
      WITH CHECK (true);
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
