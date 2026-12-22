import { describe, expect, test } from 'vitest';
import * as M from '../../src/simrt/lib/index';
import * as steam from '../../src/simrt/lib/steam';
import { atmosphere, SEA_LEVEL } from '../../src/simrt/lib/atmosphere';
import { words, options, table, sed, hash7, ago } from '../../src/simrt/lib/shell';
import { parseYaml } from '../../src/simrt/lib/yaml';

describe('simulation pack helpers: maths and numbers', () => {
  test('interpolation, lag, approach', () => {
    expect(M.interp1([0, 1, 2], [0, 10, 40], 1.5)).toBe(25);
    expect(M.interp1([0, 1, 2], [0, 10, 40], 5)).toBe(40);
    expect(M.interp1([0, 1, 2], [0, 10, 40], 3, true)).toBe(70);
    expect(M.lag(0, 1, 1, 1)).toBeCloseTo(1 - Math.exp(-1), 12);
    expect(M.approach(0, 10, 3)).toBe(3);
    expect(M.approach(5, 4, 3)).toBe(4);
    expect(M.smoothstep(0, 1, 0.5)).toBe(0.5);
  });
  test('rk4 integrates exponential decay; bisect and solveLinear', () => {
    let y = [1];
    for (let i = 0; i < 100; i++) y = M.rk4((_t, v) => [-v[0]], i * 0.01, y, 0.01);
    expect(y[0]).toBeCloseTo(Math.exp(-1), 9);
    expect(M.bisect((x) => x * x - 2, 0, 2)).toBeCloseTo(Math.SQRT2, 9);
    const x = M.solveLinear([[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], [8, -11, -3]);
    expect(x[0]).toBeCloseTo(2, 10);
    expect(x[1]).toBeCloseTo(3, 10);
    expect(x[2]).toBeCloseTo(-1, 10);
  });
  test('PID holds its limits without wind-up', () => {
    const pid = new M.PID({ kp: 1, ki: 1, min: 0, max: 1 });
    for (let i = 0; i < 100; i++) pid.step(10, 0.1);
    expect(pid.step(10, 0.1)).toBe(1);
    // Once the error turns, the output leaves the limit at once (the integral did not grow while saturated).
    expect(pid.step(-0.5, 0.1)).toBeLessThan(1);
  });
  test('repeatable random numbers', () => {
    const a = M.rng(42), b = M.rng(42);
    const xs = Array.from({ length: 5 }, () => a());
    expect(xs).toEqual(Array.from({ length: 5 }, () => b()));
    const r = M.rng(7);
    let s = 0, s2 = 0;
    for (let i = 0; i < 20000; i++) {
      const n = r.normal();
      s += n;
      s2 += n * n;
    }
    expect(Math.abs(s / 20000)).toBeLessThan(0.03);
    expect(Math.abs(s2 / 20000 - 1)).toBeLessThan(0.05);
  });
  test('ticks and number formats', () => {
    expect(M.ticks(0, 10, 5)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(M.ticks(0.13, 0.91, 4)).toEqual([0.2, 0.4, 0.6, 0.8]);
    expect(M.fmt(3.14159, 2)).toBe('3.14');
    expect(M.fmt(-2.5, 1)).toBe('−2.5');
    expect(M.fmt(-0.0001, 2)).toBe('0.00');
    expect(M.fmtGroup(1234567)).toBe('1\u2009234\u2009567');
    expect(M.fmtTime(3725)).toBe('1:02:05');
    expect(M.fmtTime(65)).toBe('1:05');
  });
});

describe('water and steam on the saturation line, against the IAPWS-95 steam tables', () => {
  test('pressures, densities and enthalpies', () => {
    const at100 = steam.satProps(100);
    expect(at100.p).toBeCloseTo(0.101418, 5);
    expect(at100.rhof).toBeCloseTo(958.35, 1);
    expect(at100.rhog).toBeCloseTo(0.5982, 3);
    expect(at100.hf).toBeCloseTo(419.17, 0);
    expect(Math.abs(at100.hg - 2675.6)).toBeLessThan(0.5);
    const at300 = steam.satProps(300);
    expect(at300.p).toBeCloseTo(8.5879, 3);
    expect(Math.abs(at300.hf - 1344.8) / 1344.8).toBeLessThan(0.001);
    expect(Math.abs(at300.hfg - 1404.8) / 1404.8).toBeLessThan(0.002);
    expect(steam.tSat(0.101325)).toBeCloseTo(99.97, 1);
    expect(steam.tSat(10)).toBeCloseTo(311.0, 0);
    expect(steam.pSat(steam.T_CRIT)).toBeCloseTo(steam.P_CRIT, 6);
    expect(steam.voidFraction(0.01, 285)).toBeGreaterThan(0.1);
    expect(steam.voidFraction(0, 285)).toBe(0);
  });
});

describe('the 1976 standard atmosphere', () => {
  test('against its table', () => {
    const sl = atmosphere(0);
    expect(sl.T).toBe(SEA_LEVEL.T);
    expect(sl.rho).toBeCloseTo(1.225, 3);
    expect(sl.a).toBeCloseTo(340.29, 1);
    expect(sl.mu).toBeCloseTo(1.7894e-5, 8);
    const at11 = atmosphere(11000);
    expect(at11.T).toBeCloseTo(216.77, 1);
    expect(at11.p / 22700).toBeCloseTo(1, 3);
    expect(atmosphere(20000).rho).toBeCloseTo(0.08891, 4);
    expect(atmosphere(32000).p / 889.06).toBeCloseTo(1, 3);
  });
});

describe('commands typed at a practice terminal', () => {
  test('words, options, tables', () => {
    expect(words('git commit -m "a b"')).toEqual(['git', 'commit', '-m', 'a b']);
    expect(words(`echo 'it''s' "say \\"hi\\"" a\\ b`)).toEqual(['echo', 'its', 'say "hi"', 'a b']);
    expect(options(['-d', '-p', '8080:80', '--name=web', 'nginx'], { flags: ['d', 'rm'], values: ['p', 'name'], many: ['p'] })).toEqual({ d: true, p: ['8080:80'], name: 'web', _: ['nginx'] });
    expect(options(['-it', '--rm', 'ubuntu', 'ls', '-l'], { flags: ['i', 't', 'rm'] }, { stopAtPositional: true })).toEqual({ i: true, t: true, rm: true, _: ['ubuntu', 'ls', '-l'] });
    expect(options(['-n3'], { values: ['n'] })).toEqual({ n: '3', _: [] });
    expect(() => options(['-x'], { flags: ['d'] })).toThrow(/unknown option/);
    expect(table([['NAME', 'READY'], ['web-1', '1/1']])).toEqual(['NAME    READY', 'web-1   1/1']);
  });
  test('sed, hashes, ages', () => {
    expect(sed('s/o/0/g', 'foo\nboo')).toBe('f00\nb00');
    expect(sed('s|(a)(b)|\\2\\1&|', 'xaby')).toBe('xbaaby');
    expect(hash7('hello')).toMatch(/^[0-9a-f]{7}$/);
    expect(hash7('hello')).toBe(hash7('hello'));
    expect(hash7('hello', 40)).toMatch(/^[0-9a-f]{40}$/);
    expect(hash7('hello')).not.toBe(hash7('hellp'));
    expect(ago(90)).toBe('About a minute ago');
    expect(ago(3 * 3600)).toBe('3 hours ago');
  });
});

describe('YAML for Kubernetes and Compose files', () => {
  test('a deployment and a service in two documents', () => {
    const docs = parseYaml(`
apiVersion: apps/v1
kind: Deployment   # a comment
metadata:
  name: web
  labels: { app: web, tier: "front end" }
spec:
  replicas: 3
  template:
    spec:
      containers:
      - name: web
        image: nginx:1.27
        ports:
          - containerPort: 80
        args: ["--port", "80",
               "--verbose"]
        command:
          - sh
          - -c
          - |
            echo hello
            echo world
---
apiVersion: v1
kind: Service
metadata: {name: web}
spec:
  ports: [{port: 80, targetPort: 8080}]
  description: >
    folded
    text
  empty:
  enabled: yes
  ratio: 0.5
  quoted: 'it''s'
`);
    expect(docs.length).toBe(2);
    const [d, s] = docs;
    expect(d.kind).toBe('Deployment');
    expect(d.metadata.labels).toEqual({ app: 'web', tier: 'front end' });
    expect(d.spec.replicas).toBe(3);
    const c = d.spec.template.spec.containers[0];
    expect(c.name).toBe('web');
    expect(c.image).toBe('nginx:1.27');
    expect(c.ports).toEqual([{ containerPort: 80 }]);
    expect(c.args).toEqual(['--port', '80', '--verbose']);
    expect(c.command).toEqual(['sh', '-c', 'echo hello\necho world\n']);
    expect(s.metadata).toEqual({ name: 'web' });
    expect(s.spec.ports).toEqual([{ port: 80, targetPort: 8080 }]);
    expect(s.spec.description).toBe('folded text\n');
    expect(s.spec.empty).toBeNull();
    expect(s.spec.enabled).toBe('yes');
    expect(s.spec.ratio).toBe(0.5);
    expect(s.spec.quoted).toBe("it's");
  });
  test('a compose file with nested lists', () => {
    const [c] = parseYaml(`services:
  db:
    image: postgres:16
    environment:
      - POSTGRES_PASSWORD=example
    volumes:
      - db:/var/lib/postgresql/data
  app:
    build: .
    depends_on: [db]
    ports:
      - "8080:80"
volumes:
  db: {}
`);
    expect(c.services.db.environment).toEqual(['POSTGRES_PASSWORD=example']);
    expect(c.services.app.depends_on).toEqual(['db']);
    expect(c.services.app.ports).toEqual(['8080:80']);
    expect(c.volumes).toEqual({ db: {} });
  });
});
