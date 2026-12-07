import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { SwaggerModule } from '@nestjs/swagger';
import { configureApp } from './bootstrap.js';

let root: string;
let adapter: FastifyAdapter;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'soms-bootstrap-'));
  mkdirSync(join(root, 'data'));
  vi.spyOn(process, 'cwd').mockReturnValue(root);
  adapter = new FastifyAdapter();
});
afterEach(async () => {
  await adapter.close();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function application() {
  return {
    get: vi.fn(() => ({ register: vi.fn() })),
    register: vi.fn().mockResolvedValue(undefined),
    enableCors: vi.fn(),
    useGlobalPipes: vi.fn(),
    useGlobalFilters: vi.fn(),
    useGlobalInterceptors: vi.fn(),
    setGlobalPrefix: vi.fn(),
  } as unknown as NestFastifyApplication;
}

describe('startup Swagger policy', () => {
  it.each(['production', 'development', 'test'])(
    'does not expose documentation by default in %s mode',
    async (mode) => {
      writeFileSync(
        join(root, 'data', 'startup.json'),
        JSON.stringify({ mode }),
      );
      const create = vi.spyOn(SwaggerModule, 'createDocument');
      const setup = vi.spyOn(SwaggerModule, 'setup');
      await configureApp(application(), adapter);
      expect(create).not.toHaveBeenCalled();
      expect(setup).not.toHaveBeenCalled();
    },
  );

  it('exposes documentation only on explicit startup opt-in', async () => {
    writeFileSync(
      join(root, 'data', 'startup.json'),
      JSON.stringify({ swaggerEnabled: true }),
    );
    const document = {
      openapi: '3.0.0',
      info: { title: 'Test', version: '1' },
      paths: {},
    };
    vi.spyOn(SwaggerModule, 'createDocument').mockReturnValue(document);
    const setup = vi
      .spyOn(SwaggerModule, 'setup')
      .mockImplementation(() => undefined);
    const app = application();
    await configureApp(app, adapter);
    expect(setup).toHaveBeenCalledWith('api/v1/docs', app, document);
  });
});
