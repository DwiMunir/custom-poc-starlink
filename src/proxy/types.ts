export type SessionRecord = {
  accessToken: string;
  createdAt: number;
};

export type CustomerQuery = {
  page: string;
  pageSize: string;
  search: string;
  status: string;
  verified: string;
  date_start: string;
  date_end: string;
  sales_id: string;
};

export type ActiveCustomerQuery = CustomerQuery & {
  billing: string;
};
