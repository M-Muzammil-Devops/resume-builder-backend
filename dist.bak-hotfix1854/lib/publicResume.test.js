"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const publicResume_1 = require("./publicResume");
(0, node_test_1.default)("public payload drops hidden contact fields and empty values", () => {
    const out = (0, publicResume_1.redactPublicContent)({
        sections: [
            {
                type: "header",
                settings: {
                    phone: false,
                    email: true,
                    dateOfBirth: false,
                    nationality: false,
                    extraField: false,
                    extraLink: false,
                },
                contact: {
                    fullName: "Ayesha",
                    phone: "+1 555",
                    email: "",
                    dateOfBirth: "1990-05-05",
                    nationality: "QA-Testland",
                    extraField: "hidden extra",
                    extraLink: "https://secret.example",
                    extraLinkHref: "https://secret.example",
                },
            },
        ],
    });
    const contact = out.sections[0].contact;
    strict_1.default.equal(contact.fullName, "Ayesha");
    strict_1.default.equal("phone" in contact, false);
    strict_1.default.equal("email" in contact, false);
    strict_1.default.equal("dateOfBirth" in contact, false);
    strict_1.default.equal("nationality" in contact, false);
    strict_1.default.equal("extraField" in contact, false);
    strict_1.default.equal("extraLink" in contact, false);
});
