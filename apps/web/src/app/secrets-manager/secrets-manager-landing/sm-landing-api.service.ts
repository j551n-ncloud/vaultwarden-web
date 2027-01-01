import { inject, Injectable } from "@angular/core";

import { RequestSMAccessRequest } from "../models/requests/request-sm-access.request";
import { SecretsManagerService } from "../shared/secrets-manager.service";

@Injectable({
  providedIn: "root",
})
export class SmLandingApiService {
  private readonly secretsManagerService = inject(SecretsManagerService);

  async requestSMAccessFromAdmins(request: RequestSMAccessRequest): Promise<void> {
    await this.secretsManagerService.requestAccess(request);
  }
}
