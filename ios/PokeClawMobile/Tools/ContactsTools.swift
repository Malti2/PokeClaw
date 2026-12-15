import Contacts
import Foundation

enum ContactsTools {
    private static let store = CNContactStore()

    private static func requestAccess() async -> Bool {
        do {
            return try await store.requestAccess(for: .contacts)
        } catch {
            return false
        }
    }

    static func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_contacts_search",
                category: .contacts,
                description: "Search iPhone Contacts by name, phone, or email.",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "required": ["query"],
                    "properties": [
                        "query": ["type": "string", "description": "Name or partial query to search."],
                    ],
                ],
                handler: { args in
                    guard await requestAccess() else {
                        return .error("Contacts access not granted on this iPhone.")
                    }
                    guard let query = args["query"] as? String, !query.isEmpty else {
                        return .error("query is required.")
                    }
                    let keys: [CNKeyDescriptor] = [
                        CNContactGivenNameKey as CNKeyDescriptor,
                        CNContactFamilyNameKey as CNKeyDescriptor,
                        CNContactOrganizationNameKey as CNKeyDescriptor,
                        CNContactPhoneNumbersKey as CNKeyDescriptor,
                        CNContactEmailAddressesKey as CNKeyDescriptor,
                    ]
                    let pred = CNContact.predicateForContacts(matchingName: query)
                    do {
                        let contacts = try store.unifiedContacts(matching: pred, keysToFetch: keys)
                        if contacts.isEmpty {
                            return .ok("No contacts matching \"\(query)\".")
                        }
                        let lines = contacts.prefix(25).map { c -> String in
                            let name = [c.givenName, c.familyName].filter { !$0.isEmpty }.joined(separator: " ")
                            let org = c.organizationName.isEmpty ? "" : " (\(c.organizationName))"
                            let phones = c.phoneNumbers.map { $0.value.stringValue }.joined(separator: ", ")
                            let emails = c.emailAddresses.map { $0.value as String }.joined(separator: ", ")
                            return "- \(name)\(org) | tel: \(phones.isEmpty ? "-" : phones) | email: \(emails.isEmpty ? "-" : emails)"
                        }
                        return .ok(lines.joined(separator: "\n"))
                    } catch {
                        return .error("Contacts search failed: \(error.localizedDescription)")
                    }
                }
            ),
            ToolDefinition(
                name: "ios_contacts_create",
                category: .contacts,
                description: "Create a new contact in iPhone Contacts.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["firstName"],
                    "properties": [
                        "firstName": ["type": "string"],
                        "lastName": ["type": "string"],
                        "phone": ["type": "string"],
                        "email": ["type": "string"],
                        "organization": ["type": "string"],
                    ],
                ],
                handler: { args in
                    guard await requestAccess() else {
                        return .error("Contacts access not granted.")
                    }
                    guard let first = args["firstName"] as? String, !first.isEmpty else {
                        return .error("firstName is required.")
                    }
                    let contact = CNMutableContact()
                    contact.givenName = first
                    if let last = args["lastName"] as? String { contact.familyName = last }
                    if let org = args["organization"] as? String { contact.organizationName = org }
                    if let phone = args["phone"] as? String, !phone.isEmpty {
                        contact.phoneNumbers = [CNLabeledValue(label: CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: phone))]
                    }
                    if let email = args["email"] as? String, !email.isEmpty {
                        contact.emailAddresses = [CNLabeledValue(label: CNLabelHome, value: email as NSString)]
                    }
                    let req = CNSaveRequest()
                    req.add(contact, toContainerWithIdentifier: nil)
                    do {
                        try store.execute(req)
                        return .ok("Saved contact \"\(first) \(contact.familyName)\".")
                    } catch {
                        return .error("Failed to create contact: \(error.localizedDescription)")
                    }
                }
            ),
        ]
    }
}
