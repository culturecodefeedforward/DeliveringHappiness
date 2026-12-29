/**
 * test_trial_request_gas_delivery_20261229.js
 * Kiểm thử đơn vị & tích hợp cục bộ cho POST /api/auth/trial/request
 * sau khi nối sang đường ống gửi email Google Apps Script (onlineKickoffEmailAdapter).
 * Hoàn toàn offline/mock: 0 gọi Supabase/GAS/Gmail thật.
 */

const assert = require('assert');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const websiteRoot = path.resolve(__dirname, '..');
const { createServer } = require(path.join(websiteRoot, 'lib', 'arch01', 'api_server'));

class MockPostgrestQuery {
    constructor(db, table) {
        this.db = db;
        this.table = table;
        this.op = 'select';
        this.filters = [];
        this.orders = [];
        this.maxRows = null;
        this.single = false;
        this.payload = null;
    }
    select() { return this; }
    eq(col, val) { this.filters.push({ op: 'eq', col, val }); return this; }
    in(col, vals) { this.filters.push({ op: 'in', col, vals }); return this; }
    order(col, opts = {}) { this.orders.push({ col, asc: opts.ascending !== false }); return this; }
    limit(n) { this.maxRows = n; return this; }
    maybeSingle() { this.single = true; return this; }
    insert(row) { this.op = 'insert'; this.payload = row; return this; }
    update(patch) { this.op = 'update'; this.payload = patch; return this; }

    _rows() {
        return this.db._tables[this.table] || [];
    }

    _match(row) {
        return this.filters.every(f => {
            if (f.op === 'eq') return row[f.col] === f.val;
            if (f.op === 'in') return f.vals.includes(row[f.col]);
            return true;
        });
    }

    async _exec() {
        const rows = this._rows();
        if (this.op === 'insert') {
            const list = Array.isArray(this.payload) ? this.payload : [this.payload];
            for (const item of list) {
                if (this.table === 'leads' && rows.some(r => r.interest_uuid === item.interest_uuid)) {
                    return { data: null, error: { code: '23505', message: 'duplicate interest_uuid' } };
                }
                rows.push(JSON.parse(JSON.stringify(item)));
            }
            return { data: list, error: null };
        }
        if (this.op === 'update') {
            const updated = [];
            for (const row of rows) {
                if (this._match(row)) {
                    Object.assign(row, JSON.parse(JSON.stringify(this.payload)));
                    updated.push(row);
                }
            }
            return { data: updated, error: null };
        }
        let result = rows.filter(r => this._match(r)).map(r => JSON.parse(JSON.stringify(r)));
        for (const o of this.orders) {
            result.sort((a, b) => {
                const av = String(a[o.col] || '');
                const bv = String(b[o.col] || '');
                return o.asc ? av.localeCompare(bv) : bv.localeCompare(av);
            });
        }
        if (this.maxRows !== null) result = result.slice(0, this.maxRows);
        if (this.single) return { data: result[0] || null, error: null };
        return { data: result, error: null };
    }

    then(resolve, reject) {
        return this._exec().then(resolve, reject);
    }
}

function createMockDb() {
    const tables = {
        cohorts: [{ id: 'DHM_TRIAL_STAGE1', name: 'Học viên Trải nghiệm Chặng 1', price_amount: 0, is_active: true }],
        people: [],
        person_contacts: [],
        user_accounts: [],
        enrollments: [],
        leads: []
    };
    const generatedLinks = [];
    const metadataUpdates = [];
    const rpcCalls = [];
    let otpCalls = 0;

    const db = {
        _tables: tables,
        _generatedLinks: generatedLinks,
        _metadataUpdates: metadataUpdates,
        _rpcCalls: rpcCalls,
        get _otpCalls() { return otpCalls; },
        from(table) { return new MockPostgrestQuery(db, table); },
        auth: {
            async signInWithOtp() {
                otpCalls += 1;
                return { data: {}, error: null };
            },
            admin: {
                async generateLink({ type, email, redirectTo, data }) {
                    const userId = crypto.createHash('sha256').update(`auth:${email}`).digest('hex').slice(0, 32);
                    const formattedUuid = `${userId.slice(0, 8)}-${userId.slice(8, 12)}-4${userId.slice(13, 16)}-8${userId.slice(17, 20)}-${userId.slice(20, 32)}`;
                    const actionLink = `${redirectTo}#access_token=MOCK_ACCESS_${formattedUuid}&refresh_token=MOCK_REFRESH_${formattedUuid}&type=${type}`;
                    generatedLinks.push({ type, email, redirectTo, data, actionLink, userId: formattedUuid });
                    return {
                        data: {
                            user: { id: formattedUuid, email, user_metadata: data || {} },
                            action_link: actionLink
                        },
                        error: null
                    };
                },
                async updateUserById(userId, updates) {
                    metadataUpdates.push({ userId, updates });
                    return { data: {}, error: null };
                }
            }
        },
        async rpc(fnName, params) {
            rpcCalls.push({ fnName, params });
            if (fnName === 'activate_trial_enrollment') {
                const personId = crypto.randomUUID();
                return { data: { person_id: personId, cohort_id: 'DHM_TRIAL_STAGE1' }, error: null };
            }
            return { data: null, error: { message: `UNKNOWN_RPC_${fnName}` } };
        }
    };
    return db;
}

function postJson(port, pathname, payload) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify(payload);
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: pathname,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        }, res => {
            let raw = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { raw += chunk; });
            res.on('end', () => {
                let data = null;
                try { data = JSON.parse(raw); } catch { data = raw; }
                resolve({ status: res.statusCode, data });
            });
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

async function withServer(db, config, fn) {
    const server = createServer(db, {
        SEPAY_WEBHOOK_TOKEN: '',
        OFFICIAL_ACCOUNT_NUMBER: '',
        ADMIN_SECRET_KEY: 'mock-admin-secret',
        JWT_SECRET: 'mock-jwt-secret-minimum-32-characters-long',
        enableQuizAnalytics: false,
        adminEmailAllowlist: [],
        onlineKickoffRedirectTo: 'https://culturecode-feedforward.vercel.app/lms',
        ...config
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
        await fn(port);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

async function run() {
    let passed = 0;

    // Case 1: Hợp lệ khi có onlineKickoffEmailAdapter (kể cả khi enableTrialAuth=false)
    {
        const db = createMockDb();
        const sentEmails = [];
        await withServer(db, {
            enableTrialAuth: false,
            onlineKickoffEmailAdapter: {
                async sendActivationEmail(payload) {
                    sentEmails.push(payload);
                    return { success: true, email_sent: true };
                }
            }
        }, async port => {
            const res = await postJson(port, '/api/auth/trial/request', {
                email: 'learner.trial@example.com',
                full_name: 'Học Viên Thử',
                phone: '0912345678',
                consent: true
            });
            assert.strictEqual(res.status, 200, `Case 1 status mismatch: ${res.status} ${JSON.stringify(res.data)}`);
            assert.strictEqual(res.data.success, true);
            assert.strictEqual(res.data.lms_provisioned, true);
            assert.strictEqual(res.data.email_status, 'SENT');
            assert.strictEqual(res.data.activationUrl, undefined, 'Không được trả activationUrl về trình duyệt');
            assert.strictEqual(db._otpCalls, 0, 'Không được gọi Supabase signInWithOtp');
            assert.strictEqual(db._generatedLinks.length, 1);
            assert.strictEqual(db._metadataUpdates.length, 1);
            assert.strictEqual(db._metadataUpdates[0].updates.email_confirm, undefined, 'Không được gửi email_confirm: true sau generateLink');
            assert.strictEqual(db._rpcCalls.length, 1);
            assert.strictEqual(sentEmails.length, 1);
            assert.strictEqual(db._tables.leads.length, 1);
            assert.strictEqual(db._tables.leads[0].source, 'lms_trial_modal');

            // Case 2: Gửi lại cùng email trong vòng 60 giây -> HTTP 429
            const retryRes = await postJson(port, '/api/auth/trial/request', {
                email: 'learner.trial@example.com',
                full_name: 'Học Viên Thử',
                phone: '0912345678',
                consent: true
            });
            assert.strictEqual(retryRes.status, 429, `Case 2 status mismatch: ${retryRes.status} ${JSON.stringify(retryRes.data)}`);
            assert.strictEqual(retryRes.data.error, 'RATE_LIMIT_EXCEEDED');
            assert.ok(retryRes.data.retry_after_seconds > 0);
            assert.ok(typeof retryRes.data.message === 'string' && retryRes.data.message.includes('giây'));
            passed += 2;
            console.log('PASS Case 1: GAS delivery succeeds with enableTrialAuth=false (source=lms_trial_modal, 0 OTP calls)');
            console.log('PASS Case 2: 60s rate limit returns HTTP 429 with retry_after_seconds and Vietnamese message');
        });
    }

    // Case 3: Adapter GAS báo lỗi -> HTTP 502 ACTIVATION_EMAIL_FAILED
    {
        const db = createMockDb();
        await withServer(db, {
            enableTrialAuth: false,
            onlineKickoffEmailAdapter: {
                async sendActivationEmail() {
                    return { success: false, error: 'GAS_EMAIL_HTTP_500' };
                }
            }
        }, async port => {
            const res = await postJson(port, '/api/auth/trial/request', {
                email: 'fail.trial@example.com',
                full_name: 'Học Viên Lỗi',
                phone: '0987654321',
                consent: true
            });
            assert.strictEqual(res.status, 502, `Case 3 status mismatch: ${res.status} ${JSON.stringify(res.data)}`);
            assert.strictEqual(res.data.success, false);
            assert.strictEqual(res.data.error, 'ACTIVATION_EMAIL_FAILED');
            assert.ok(typeof res.data.message === 'string' && res.data.message.length > 0);
            passed += 1;
            console.log('PASS Case 3: GAS failure returns HTTP 502 ACTIVATION_EMAIL_FAILED with Vietnamese message');
        });
    }

    // Case 4: Không có adapter GAS và enableTrialAuth=false -> HTTP 503 TRIAL_AUTH_DISABLED
    {
        const db = createMockDb();
        await withServer(db, {
            enableTrialAuth: false,
            onlineKickoffEmailAdapter: null
        }, async port => {
            const res = await postJson(port, '/api/auth/trial/request', {
                email: 'disabled.trial@example.com',
                full_name: 'Học Viên Tắt',
                phone: '0911223344',
                consent: true
            });
            assert.strictEqual(res.status, 503, `Case 4 status mismatch: ${res.status} ${JSON.stringify(res.data)}`);
            assert.strictEqual(res.data.error, 'TRIAL_AUTH_DISABLED');
            passed += 1;
            console.log('PASS Case 4: Missing GAS adapter + enableTrialAuth=false stays fail-closed (HTTP 503)');
        });
    }

    // Case 5: Thiếu consent: true hoặc SĐT sai -> HTTP 400
    {
        const db = createMockDb();
        let called = false;
        await withServer(db, {
            enableTrialAuth: false,
            onlineKickoffEmailAdapter: {
                async sendActivationEmail() {
                    called = true;
                    return { success: true };
                }
            }
        }, async port => {
            const noConsent = await postJson(port, '/api/auth/trial/request', {
                email: 'bad.trial@example.com',
                full_name: 'Học Viên Sai',
                phone: '0912345678',
                consent: false
            });
            assert.strictEqual(noConsent.status, 400);
            assert.strictEqual(noConsent.data.error, 'TRIAL_CONSENT_REQUIRED');

            const badPhone = await postJson(port, '/api/auth/trial/request', {
                email: 'bad.trial@example.com',
                full_name: 'Học Viên Sai',
                phone: '12345',
                consent: true
            });
            assert.strictEqual(badPhone.status, 400);
            assert.strictEqual(badPhone.data.error, 'INVALID_TRIAL_REQUEST');
            assert.strictEqual(called, false);
            passed += 1;
            console.log('PASS Case 5: Missing consent or invalid phone rejected with HTTP 400');
        });
    }

    console.log(`\nALL_TRIAL_GAS_TESTS_PASSED (${passed}/5)`);
}

run().catch(err => {
    console.error('TEST_FAILED:', err);
    process.exit(1);
});
