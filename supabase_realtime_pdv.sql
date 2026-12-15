-- Ativa Supabase Realtime para Caixa e Vendas (executar no SQL Editor do Supabase)
-- Script idempotente: pode ser executado mais de uma vez sem erro.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'caixa_sessoes'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.caixa_sessoes;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'vendas'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.vendas;
  END IF;
END $$;
