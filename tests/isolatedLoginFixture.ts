// Load before the server computes its password records. These credentials exist
// only in this test process and are never included in the server bundle.
import { randomUUID } from 'node:crypto';
export const testAdminPassword = randomUUID();
export const testEmployeePassword = randomUUID();
process.env.ADMIN_PASSWORD = testAdminPassword;
process.env.EMPLOYEE_PASSWORD = testEmployeePassword;
delete process.env.ADMIN_PASSWORD_HASH;
