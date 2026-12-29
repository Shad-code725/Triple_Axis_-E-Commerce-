import type { INestApplication } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { type AppRoute, routesOf } from '../openapi/routes';

export type { AppRoute };

// Every route the app serves, read from the controllers' metadata (src/openapi/routes.ts).
export const appRoutes = (app: INestApplication): AppRoute[] => routesOf(app.get(ModulesContainer));
