import { expect,it } from 'vitest';
import { localReturnTo } from './auth-redirect';
it('keeps auth return paths on the current origin',()=>{
 const origin='https://example.test';
 expect(localReturnTo('/invite/123?return=1',origin)).toBe('/invite/123?return=1');
 for(const value of ['//evil.example','/\\evil.example','https://evil.example','javascript:alert(1)',null])expect(localReturnTo(value,origin)).toBe('/dashboard');
});
