import { IsBoolean } from 'class-validator';

/** Spec 1.0.7 §3.3: the admin toggle body for `PATCH /admin/providers/:id/auto-accept`. */
export class ProviderAutoAcceptDto {
  @IsBoolean()
  enabled: boolean;
}
