import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import type { AppConfig } from "../config/env.js";

export interface QueryExecutor {
  query<T = unknown>(sql: string, params?: unknown[]): Promise<[T[], unknown]>;
  execute(sql: string, params?: unknown[]): Promise<[ResultSetHeader, unknown]>;
}

export interface DatabasePool extends QueryExecutor {
  getConnection(): Promise<DatabaseConnection>;
  ping(): Promise<void>;
  end(): Promise<void>;
}

export interface DatabaseConnection extends QueryExecutor {
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

class MysqlPoolWrapper implements DatabasePool {
  constructor(private readonly pool: Pool) {}

  async query<T = unknown>(sql: string, params?: unknown[]): Promise<[T[], unknown]> {
    const [rows, fields] = await this.pool.query<RowDataPacket[]>(sql, params);
    return [rows as unknown as T[], fields];
  }

  async execute(sql: string, params?: unknown[]): Promise<[ResultSetHeader, unknown]> {
    return this.pool.execute<ResultSetHeader>(sql, params as never);
  }

  async getConnection(): Promise<DatabaseConnection> {
    const conn: PoolConnection = await this.pool.getConnection();
    return {
      query: async <T = unknown>(sql: string, params?: unknown[]): Promise<[T[], unknown]> => {
        const [rows, fields] = await conn.query<RowDataPacket[]>(sql, params);
        return [rows as unknown as T[], fields];
      },
      execute: (sql: string, params?: unknown[]) =>
        conn.execute<ResultSetHeader>(sql, params as never),
      beginTransaction: () => conn.beginTransaction(),
      commit: () => conn.commit(),
      rollback: () => conn.rollback(),
      release: () => conn.release(),
    };
  }

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async end(): Promise<void> {
    await this.pool.end();
  }
}

export function createMariaDbPool(config: AppConfig["mariadb"]): DatabasePool {
  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    connectionLimit: config.connectionLimit,
    waitForConnections: true,
    timezone: "Z",
    charset: "utf8mb4",
  });
  return new MysqlPoolWrapper(pool);
}
