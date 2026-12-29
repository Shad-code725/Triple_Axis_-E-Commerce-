import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import type { ModulesContainer } from '@nestjs/core';
import { ACCESS_RULE, type AccessRule } from '../common/access';

export interface AppRoute {
  method: string;
  path: string;
  name: string;
  rule: AccessRule | undefined;
  controller: new (...args: never[]) => object;
  handler: string;
}

// Every route the app serves, read from the controllers' metadata (the route matrix, TC-PLT-04, and the
// OpenAPI document, TC-INT-13, use the same list). Paths are without the /api/v1 prefix.
export function routesOf(modules: ModulesContainer): AppRoute[] {
  const routes: AppRoute[] = [];
  for (const module of modules.values()) {
    for (const wrapper of module.controllers.values()) {
      const cls = wrapper.metatype as (new (...args: never[]) => object) | null;
      if (cls === null || typeof cls !== 'function') continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, cls) ?? '');
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        const handler = (cls.prototype as Record<string, unknown>)[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (sub === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
        const path = '/' + [base, sub].filter((p) => p !== '' && p !== '/').join('/');
        const rule = (Reflect.getMetadata(ACCESS_RULE, handler) ?? Reflect.getMetadata(ACCESS_RULE, cls)) as AccessRule | undefined;
        routes.push({ method, path, name: `${cls.name}.${name}`, rule, controller: cls, handler: name });
      }
    }
  }
  return routes;
}
