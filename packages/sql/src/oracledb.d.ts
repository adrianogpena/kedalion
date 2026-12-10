// The part of oracledb 26.1 (thin mode) this package uses; the driver ships no types.
declare module "oracledb" {
  interface DbType {
    readonly num: number;
    readonly name: string;
  }
  interface FetchMetadata {
    name: string;
    dbType: DbType;
  }
  interface FetchTypeResult {
    type?: DbType;
    converter?: (value: any) => unknown;
  }
  interface OracleDb {
    OUT_FORMAT_ARRAY: number;
    STRING: DbType;
    BUFFER: DbType;
    fetchTypeHandler?: (meta: FetchMetadata) => FetchTypeResult | undefined;
    getConnection(attrs: { connectString: string; user: string; password: string; connectTimeout?: number }): Promise<any>;
  }
  const oracledb: OracleDb;
  export default oracledb;
  export type { DbType, FetchMetadata, FetchTypeResult };
}
