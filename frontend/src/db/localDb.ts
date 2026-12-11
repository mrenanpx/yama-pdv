import Dexie, { type Table } from 'dexie';

export interface LocalVenda {
  id: string; // UUID
  sessao_id: string;
  unidade: string;
  numero_sequencial: number;
  setor: string;
  valor: number;
  quantidade: number;
  forma_pagto: string;
  observacao: string;
  is_caixa_2: boolean;
  criado_em: string;
  sync_status: 'synced' | 'pending';
  sync_action?: 'insert' | 'cancel';
}

export interface LocalSessao {
  id: string;
  unidade: string;
  status: 'ABERTO' | 'FECHADO';
  troco_inicial: number;
  caixa_2_ativo: boolean;
  aberto_em: string;
  fechado_em?: string;
  repasse_caixa_2?: number;
  sync_status: 'synced' | 'pending';
}

export interface LocalStorageQueue {
  id?: number;
  bucket: string;
  caminho: string;
  blob: Blob;
  contentType: string;
  criado_em: string;
}

export interface LocalFuncionarioHoras {
  id: string; // UUID
  unidade: string; // 'MOGI' | 'SUZANO'
  nome: string;
  cargo?: string;
  data_nascimento?: string; // 6 dígitos DDMMAA (ex: '240889')
  entrada_seg_sex?: string; // HH:MM opcional (sobrescreve padrão da unidade)
  entrada_sabado?: string; // HH:MM opcional (sobrescreve padrão da unidade)
  carga_seg_sex_min?: number;
  almoco_seg_sex_min?: number;
  carga_sabado_min?: number;
  almoco_sabado_min?: number;
  tolerancia_min?: number;
  ativo: boolean; // false quando removido
  criado_em: string;
  sync_status: 'synced' | 'pending';
}

export interface LocalLancamentoHoras {
  id: string; // UUID
  funcionario_id: string;
  unidade: string;
  data: string; // YYYY-MM-DD
  tipo: 'POSITIVA' | 'NEGATIVA' | 'AJUSTE';
  minutos: number; // positivo para crédito (+), negativo para débito (-)
  observacao: string;
  excluido?: boolean;
  criado_em: string;
  sync_status: 'synced' | 'pending';
}

export interface LocalConfigJornada {
  unidade: string; // PK: 'MOGI' | 'SUZANO'
  entrada_seg_sex: string; // ex: '09:00'
  carga_seg_sex_min: number; // ex: 480 (8h)
  almoco_seg_sex_min: number; // ex: 60 (1h)
  entrada_sabado: string; // ex: '09:00'
  carga_sabado_min: number; // ex: 300 (5h)
  almoco_sabado_min: number; // ex: 0
  tolerancia_min: number; // ex: 5 (±5 min)
  atualizado_em: string;
  sync_status: 'synced' | 'pending';
}

export interface LocalRegistroPonto {
  id: string; // `${funcionario_id}_${data}`
  funcionario_id: string;
  unidade: string;
  data: string; // YYYY-MM-DD
  entrada?: string; // HH:MM
  saida_almoco?: string; // HH:MM
  volta_almoco?: string; // HH:MM
  saida?: string; // HH:MM
  lancamento_id?: string; // ID do LocalLancamentoHoras gerado automaticamente
  saldo_minutos?: number;
  sem_almoco_modo?: 'SEM_ALMOCO' | 'DESCONTOU_PADRAO';
  atualizado_em: string;
  sync_status: 'synced' | 'pending';
}

export class YamaPDVDatabase extends Dexie {
  vendas!: Table<LocalVenda, string>;
  sessoes!: Table<LocalSessao, string>;
  storageQueue!: Table<LocalStorageQueue, number>;
  funcionariosHoras!: Table<LocalFuncionarioHoras, string>;
  lancamentosHoras!: Table<LocalLancamentoHoras, string>;
  configJornada!: Table<LocalConfigJornada, string>;
  registrosPonto!: Table<LocalRegistroPonto, string>;

  constructor() {
    super('YamaPDVLocalDB');
    this.version(1).stores({
      vendas: 'id, sessao_id, unidade, numero_sequencial, sync_status, criado_em',
      sessoes: 'id, unidade, status, aberto_em, sync_status',
      storageQueue: '++id, bucket, caminho, criado_em'
    });
    this.version(2).stores({
      vendas: 'id, sessao_id, unidade, numero_sequencial, sync_status, criado_em',
      sessoes: 'id, unidade, status, aberto_em, sync_status',
      storageQueue: '++id, bucket, caminho, criado_em',
      funcionariosHoras: 'id, unidade, ativo, sync_status, criado_em',
      lancamentosHoras: 'id, funcionario_id, unidade, data, sync_status, criado_em'
    });
    this.version(3).stores({
      vendas: 'id, sessao_id, unidade, numero_sequencial, sync_status, criado_em',
      sessoes: 'id, unidade, status, aberto_em, sync_status',
      storageQueue: '++id, bucket, caminho, criado_em',
      funcionariosHoras: 'id, unidade, data_nascimento, ativo, sync_status, criado_em',
      lancamentosHoras: 'id, funcionario_id, unidade, data, sync_status, criado_em',
      configJornada: 'unidade, sync_status',
      registrosPonto: 'id, funcionario_id, unidade, data, sync_status'
    });
  }
}

export const dbLocal = new YamaPDVDatabase();
