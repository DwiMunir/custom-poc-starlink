import axios, { type AxiosInstance } from "axios";
import type { ActiveCustomerQuery, CustomerQuery } from "./types";

export class TargetClient {
  constructor(private readonly http: AxiosInstance) {}

  async login(email: string, password: string): Promise<unknown> {
    const { data } = await this.http.post("/auth/login", {
      email,
      password,
    });

    return data;
  }

  async customers(accessToken: string, query: CustomerQuery): Promise<unknown> {
    const { data } = await this.http.get("/customer", {
      params: query,
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    return data;
  }

  async activeCustomers(accessToken: string, query: ActiveCustomerQuery): Promise<unknown> {
    const { data } = await this.http.get("/customer/active", {
      params: query,
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    return data;
  }
}

export function createTargetClient(baseURL: string, timeoutMs: number): TargetClient {
  const http = axios.create({
    baseURL,
    timeout: timeoutMs,
  });

  return new TargetClient(http);
}
