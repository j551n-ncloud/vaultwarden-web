import { TestBed } from "@angular/core/testing";
import { mock, mockReset } from "jest-mock-extended";

import { SecretsManagerService } from "./secrets-manager.service";
import { SmNamesService } from "./sm-names.service";

describe("SmNamesService", () => {
  const secretsManagerService = mock<SecretsManagerService>();
  let service: SmNamesService;

  beforeEach(() => {
    mockReset(secretsManagerService);
    TestBed.configureTestingModule({
      providers: [{ provide: SecretsManagerService, useValue: secretsManagerService }],
    });
    service = TestBed.inject(SmNamesService);
  });

  it("gives the email and the name of the group for the server to compare", async () => {
    secretsManagerService.getMembers.mockResolvedValue([
      { id: "u", userId: "user", name: "Ben", email: "ben@example.com" },
    ]);
    secretsManagerService.getGroups.mockResolvedValue([{ id: "g", name: "Devs" }]);

    const { members, expected } = await service.people("o1", true);

    expect(members.get("u")).toBe("Ben (ben@example.com)");
    expect([...expected]).toEqual([
      ["u", "ben@example.com"],
      ["g", "Devs"],
    ]);
  });

  it("shows members with their email, since they choose their name themselves", async () => {
    organizationUserApiService.getAllMiniUserDetails.mockResolvedValue({
      data: [
        { id: "m1", userId: "u1", name: "Ann\u2800", email: "eve@example.com" },
        { id: "m2", userId: "u2", name: "", email: "ben@example.com" },
      ],
    } as never);

    const { byMemberId, byUserId } = await service.members("o1");

    expect(byUserId.get("u1")).toBe("Ann⟨U+2800⟩ (eve@example.com)");
    expect(byMemberId.get("m2")).toBe("ben@example.com");
  });

  it("makes no request about groups while they are off", async () => {
    secretsManagerService.getMembers.mockResolvedValue([]);

    await service.people("o1", false);

    expect(secretsManagerService.getGroups).not.toHaveBeenCalled();
  });

  it("hands on whether the names are still wanted", async () => {
    secretsManagerService.getMembers.mockResolvedValue([]);
    const stillWanted = () => false;

    await service.members("o1", stillWanted);

    expect(secretsManagerService.getMembers).toHaveBeenCalledWith("o1", stillWanted);
  });
});
