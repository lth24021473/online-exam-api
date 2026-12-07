import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express from 'express';
import { AppModule } from './app.module';

function resolveTrustProxy(raw?: string): boolean | number | string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === 'true') return true;
  if (trimmed.toLowerCase() === 'false') return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

export function configureApp(
  app: INestApplication,
  options?: { enableSwagger?: boolean },
): INestApplication {
  const trustProxy = resolveTrustProxy(process.env.TRUST_PROXY);
  if (trustProxy !== undefined) {
    const adapter = app.getHttpAdapter?.();
    const instance = adapter?.getInstance?.() as express.Express | undefined;
    if (typeof instance?.set === 'function') {
      instance.set('trust proxy', trustProxy);
    }
  }

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ limit: '100kb', extended: true }));

  const origins = process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',')
        .map((o) => o.trim())
        .filter(Boolean)
    : ['http://localhost:5173', 'http://127.0.0.1:5173'];
  app.enableCors({
    origin: origins,
    credentials: true,
  });

  app.setGlobalPrefix('api/v1', {
    exclude: [
      'health',
      'health/(.*)',
      'api/v1/health',
      'api/v1/health/(.*)',
    ],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  if (options?.enableSwagger !== false) {
    const config = new DocumentBuilder()
      .setTitle('Online Exam API')
      .setDescription(
        'API documentation for the online multiple-choice exam system',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);

    SwaggerModule.setup('docs', app, document);
  }

  return app;
}

export async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  await app.listen(process.env.PORT ?? 3000);
}

if (require.main === module) {
  void bootstrap();
}
