import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";

import { ApiService } from "@bitwarden/common/abstractions/api.service";

import { SecretsManagerService } from "../shared/secrets-manager.service";

import { SmLandingApiService } from "./sm-landing-api.service";

describe("SmLandingApiService", () => {
  it("sends the request for access like every request of the Secrets Manager", async () => {
    const apiService = mock<ApiService>();
    const secretsManagerService = mock<SecretsManagerService>();
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: apiService },
        { provide: SecretsManagerService, useValue: secretsManagerService },
      ],
    });
    const request = { OrganizationId: "o1", EmailContent: "please" } as never;

    await TestBed.inject(SmLandingApiService).requestSMAccessFromAdmins(request);

    expect(secretsManagerService.requestAccess).toHaveBeenCalledWith(request);
    expect(apiService.send).not.toHaveBeenCalled();
  });
});
